import { describe, expect, it, vi } from 'vitest';
import {
  decideResolution,
  documentChanged,
  emptyAnchor,
  findQuote,
  handleBookmarkShortcut,
  anchorAfterExactRefind,
  nextStoredStatus,
  pdfPageAt,
  scrollMetrics,
  shouldHighlight,
  type Anchor,
  type ResolveFacts,
} from './anchor';

function facts(over: Omit<Partial<ResolveFacts>, 'anchor'> & { anchor?: Partial<Anchor> } = {}): ResolveFacts {
  const { anchor, ...rest } = over;
  return {
    kind: 'passage',
    anchor: { ...emptyAnchor(), quote: 'needle', heading_id: 'h', heading_text: 'H', fraction: 0.4, ...anchor },
    docExists: true,
    docChanged: false,
    quoteSearchable: true,
    quoteFound: false,
    headingIdFound: false,
    headingTextFound: false,
    isPdf: false,
    ...rest,
  };
}

describe('findQuote', () => {
  it('finds a quote and normalises whitespace in the saved quote', () => {
    expect(findQuote('one two three', 'two\n  three')).toEqual({ start: 4, end: 13 });
  });

  it('returns null when the quote is gone or empty', () => {
    expect(findQuote('one two', 'zzz')).toBeNull();
    expect(findQuote('one two', '   ')).toBeNull();
  });

  it('uses prefix and suffix to pick between repeats', () => {
    const text = 'alpha cat beta. gamma cat delta.';
    expect(findQuote(text, 'cat', 'gamma ', ' delta')?.start).toBe(22);
    expect(findQuote(text, 'cat', 'alpha ', ' beta')?.start).toBe(6);
  });

  it('falls back to the hint position when context does not help', () => {
    const text = 'x cat x cat x cat';
    expect(findQuote(text, 'cat', '', '', 15)?.start).toBe(14);
    expect(findQuote(text, 'cat', '', '', 0)?.start).toBe(2);
  });
});

describe('re-find order and statuses', () => {
  it('missing when the document is gone', () => {
    expect(decideResolution(facts({ docExists: false, quoteFound: true }))).toEqual({ method: 'none', status: 'missing' });
  });

  it('quote first: exact even if the file changed', () => {
    expect(decideResolution(facts({ quoteFound: true, headingIdFound: true, docChanged: true }))).toEqual({
      method: 'quote',
      status: 'exact',
    });
  });

  it('then heading id, then heading text, both approximate', () => {
    expect(decideResolution(facts({ headingIdFound: true, headingTextFound: true }))).toEqual({
      method: 'heading_id',
      status: 'approximate',
    });
    expect(decideResolution(facts({ headingTextFound: true }))).toEqual({ method: 'heading_text', status: 'approximate' });
  });

  it('then the fraction: changed when the file was modified, approximate otherwise', () => {
    expect(decideResolution(facts({ docChanged: true }))).toEqual({ method: 'fraction', status: 'changed' });
    expect(decideResolution(facts({ docChanged: false }))).toEqual({ method: 'fraction', status: 'approximate' });
  });

  it('PDF falls back to the page', () => {
    const f = facts({ isPdf: true, quoteSearchable: false, docChanged: true, anchor: { page: 7 } });
    expect(decideResolution(f)).toEqual({ method: 'page', status: 'changed' });
    expect(decideResolution({ ...f, docChanged: false })).toEqual({ method: 'page', status: 'exact' });
  });

  it('a spot on an unchanged file is exact at its saved fraction', () => {
    const f = facts({ kind: 'spot', anchor: { quote: '' }, headingIdFound: true });
    expect(decideResolution(f)).toEqual({ method: 'fraction', status: 'exact' });
    expect(decideResolution({ ...f, docChanged: true })).toEqual({ method: 'heading_id', status: 'approximate' });
  });

  it('detects a changed file from mtime', () => {
    expect(documentChanged({ doc_mtime: 100 }, 100)).toBe(false);
    expect(documentChanged({ doc_mtime: 100 }, 101)).toBe(true);
    expect(documentChanged({ doc_mtime: null }, 101)).toBe(false);
  });
});

describe('stored status and highlights', () => {
  it('only downgrades on its own; approximate waits for Confirm', () => {
    expect(nextStoredStatus('exact', 'approximate')).toBe('approximate');
    expect(nextStoredStatus('exact', 'changed')).toBe('changed');
    expect(nextStoredStatus('approximate', 'exact')).toBe('approximate');
    expect(nextStoredStatus('changed', 'exact')).toBe('changed');
    expect(nextStoredStatus('exact', 'missing')).toBe('exact');
  });

  it('an exact quote re-find stores the new mtime and size and leaves changed as the last resort', () => {
    const anchor = { ...emptyAnchor(), quote: 'needle', doc_mtime: 10, doc_size: 100, heading_id: 'h', heading_text: 'H', fraction: 0.4 };
    const found = decideResolution(facts({ quoteFound: true, docChanged: true, anchor }));
    expect(found).toEqual({ method: 'quote', status: 'exact' });
    const next = anchorAfterExactRefind(anchor, found, 50, 120);
    expect(next).toMatchObject({ doc_mtime: 50, doc_size: 120, quote: 'needle' });
    expect(nextStoredStatus('exact', found.status)).toBe('exact');
    expect(anchorAfterExactRefind(next!, found, 50, 120)).toBeNull();
    // The file matches the last exact find, so a miss is not "changed".
    expect(decideResolution(facts({ docChanged: false, headingIdFound: true, anchor: next! })).status).toBe('approximate');
    // Only a newer file, with nothing but the fraction left, is "changed".
    expect(decideResolution(facts({ docChanged: true, anchor: next! }))).toEqual({ method: 'fraction', status: 'changed' });
    expect(anchorAfterExactRefind(anchor, { method: 'heading_id', status: 'approximate' }, 50, 120)).toBeNull();
  });

  it('highlights only exact passages found by quote', () => {
    const exact = { method: 'quote' as const, status: 'exact' as const };
    expect(shouldHighlight('passage', 'exact', exact)).toBe(true);
    expect(shouldHighlight('passage', 'approximate', exact)).toBe(false);
    expect(shouldHighlight('spot', 'exact', { method: 'fraction', status: 'exact' })).toBe(false);
    expect(shouldHighlight('passage', 'exact', { method: 'heading_id', status: 'approximate' })).toBe(false);
    expect(shouldHighlight('passage', 'changed', { method: 'fraction', status: 'changed' })).toBe(false);
  });
});

describe('positions', () => {
  it('fraction and progress', () => {
    expect(scrollMetrics(0, 500, 2000)).toEqual({ fraction: 0, progress: 0.25 });
    expect(scrollMetrics(1500, 500, 2000)).toEqual({ fraction: 0.75, progress: 1 });
    expect(scrollMetrics(0, 800, 600).progress).toBe(1);
  });

  it('finds the PDF page under the top edge', () => {
    const pages = [
      { page: 1, top: 0, height: 100 },
      { page: 2, top: 110, height: 100 },
      { page: 3, top: 220, height: 100 },
    ];
    expect(pdfPageAt(pages, 160)).toEqual({ page: 2, page_fraction: 0.5 });
    expect(pdfPageAt(pages, 0)).toEqual({ page: 1, page_fraction: 0 });
    expect(pdfPageAt([], 0)).toBeNull();
  });
});

describe('Ctrl+D', () => {
  function key(init: Partial<KeyboardEvent>) {
    return { key: 'd', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...init } as unknown as KeyboardEvent & {
      preventDefault: ReturnType<typeof vi.fn>;
    };
  }

  it('prevents the browser bookmark dialog and opens ours', () => {
    const open = vi.fn();
    const e = key({ ctrlKey: true });
    expect(handleBookmarkShortcut(e, open)).toBe(true);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    const mac = key({ metaKey: true, key: 'D' });
    expect(handleBookmarkShortcut(mac, open)).toBe(true);
    expect(mac.preventDefault).toHaveBeenCalled();
  });

  it('ignores plain d and other chords', () => {
    const open = vi.fn();
    for (const e of [key({}), key({ ctrlKey: true, shiftKey: true }), key({ ctrlKey: true, key: 'f' })]) {
      expect(handleBookmarkShortcut(e, open)).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(open).not.toHaveBeenCalled();
  });
});

import { groupBookmarks, parseTags, type Bookmark } from './bookmarksApi';

describe('panel helpers', () => {
  const bm = (id: string, rel: string, tags: string[], fraction = 0): Bookmark =>
    ({
      id,
      root_id: 'r',
      rel,
      kind: 'spot',
      label: id,
      note: '',
      tags,
      anchor: { ...emptyAnchor(), fraction },
      status: 'exact',
      stored_status: 'exact',
      created_at: '',
      updated_at: '',
      doc: { exists: rel !== 'gone.html', root_path: '', size: 0, mtime: 0 },
    }) as Bookmark;

  it('groups by document, orders by position, and filters by every chosen tag', () => {
    const rows = [bm('a', 'b.html', ['work'], 0.5), bm('b', 'a.html', ['work', 'todo']), bm('c', 'b.html', [], 0.1), bm('d', 'gone.html', ['Work'])];
    const all = groupBookmarks(rows, []);
    expect(all.map((g) => g.rel)).toEqual(['a.html', 'b.html', 'gone.html']);
    expect(all[1].items.map((b) => b.id)).toEqual(['c', 'a']);
    expect(all[2].missing).toBe(true);
    expect(groupBookmarks(rows, ['work']).flatMap((g) => g.items.map((b) => b.id))).toEqual(['b', 'a', 'd']);
    expect(groupBookmarks(rows, ['work', 'todo']).flatMap((g) => g.items.map((b) => b.id))).toEqual(['b']);
  });

  it('parses flat tags', () => {
    expect(parseTags(' a ,b,, A ', ['b'])).toEqual(['b', 'a']);
  });
});
