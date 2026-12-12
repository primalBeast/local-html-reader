import { afterEach, describe, expect, it, vi } from 'vitest';
import { findQuote } from './anchor';
import type { TreeNode } from './api';
import {
  FILES_PER_PAGE,
  PANEL_HIT_CAP,
  HitSession,
  acceptHits,
  collectHits,
  contextsAgree,
  displayHitText,
  fileKey,
  createPeekSaver,
  EXPAND_ALL_CONCURRENCY,
  collapseAllState,
  expandAllState,
  filesToExpand,
  formatHitCount,
  filesInTree,
  linkAbortSignals,
  runTaskPool,
  hitActivation,
  hitsFillPanel,
  openFileMatchCount,
  panelHits,
  remainingHitCount,
  remainingHitsLabel,
  rowBefore,
  groupAllHits,
  hitAfter,
  hitFallbackAnchor,
  hitKeyAction,
  isHitFocusTarget,
  locateHit,
  nextFileCount,
  persistPeekSettings,
  persistSearchPanel,
  readPeekSettings,
  readSearchPanel,
  rowIndexForHit,
  stepHit,
  virtualSlice,
  type FileHitState,
  type FileRef,
  type HitQuery,
  type HitSnippet,
} from './searchHits';

function file(rel: string, name = rel): FileRef {
  return { root_id: 'r', rel, name, root_path: '/docs' };
}

function snip(index: number, before = '', match = 'cat', after = ''): HitSnippet {
  return { index, before, match, after };
}

function query(q: string, extra: Partial<HitQuery> = {}): HitQuery {
  return { q, regex: false, matchCase: false, wholeWord: false, context: 'medium', ...extra };
}

function closestStub(className: string): EventTarget {
  const classes = new Set(className.split(/\s+/).filter(Boolean));
  return {
    closest(sel: string) {
      const wanted = sel.split(',').map((part) => part.trim().replace(/^\./, ''));
      return wanted.some((name) => classes.has(name)) ? this : null;
    },
  } as unknown as EventTarget;
}

describe('groupAllHits', () => {
  const files = [file('a.html', 'a'), file('b.html', 'b'), file('c.html', 'c')];

  it('puts each file’s hits under a heading and shows a loading row while a file is in flight', () => {
    const states = new Map<string, FileHitState>([
      [fileKey(files[0]), { status: 'ready', total: 2, hits: [snip(0, 'aa ', 'cat', ' bb'), snip(1)] }],
      [fileKey(files[1]), { status: 'loading' }],
    ]);
    const rows = groupAllHits(files, states);
    expect(rows.map((row) => row.kind)).toEqual(['head', 'hit', 'hit', 'head', 'loading', 'head', 'loading']);
    expect(rows[0]).toMatchObject({ kind: 'head', file: { rel: 'a.html' } });
    expect(rows[2]).toMatchObject({ kind: 'hit', hit: { index: 1 } });
    expect(rows[4]).toMatchObject({ kind: 'loading', file: { rel: 'b.html' } });
  });

  it('keeps a loading row after the hits that have arrived when more pages are pending', () => {
    const states = new Map<string, FileHitState>([
      [fileKey(files[0]), { status: 'ready', total: 3, hits: [snip(0), snip(1)] }],
    ]);
    const rows = groupAllHits([files[0]], states);
    expect(rows.map((row) => row.kind)).toEqual(['head', 'hit', 'hit', 'loading']);
  });
});

describe('file paging', () => {
  it('loads about 50 files per page and stops at the end', () => {
    expect(FILES_PER_PAGE).toBe(50);
    expect(nextFileCount(0, 120)).toBe(50);
    expect(nextFileCount(50, 120)).toBe(100);
    expect(nextFileCount(100, 120)).toBe(120);
    expect(nextFileCount(120, 120)).toBe(120);
  });

  it('walks tree files in display order, including nested folders', () => {
    const nodes: TreeNode[] = [
      {
        name: 'guides',
        rel: 'guides',
        kind: 'dir',
        root_id: 'r',
        root_path: '/docs',
        children: [
          { name: 'a.html', rel: 'guides/a.html', kind: 'file', root_id: 'r', root_path: '/docs' },
        ],
      },
      { name: 'b.html', rel: 'b.html', kind: 'file', root_id: 'r', root_path: '/docs' },
    ];
    expect(filesInTree(nodes).map((item) => item.rel)).toEqual(['guides/a.html', 'b.html']);
  });

  it('virtualizes a fixed row height and only covers the rows on screen', () => {
    const slice = virtualSlice(1000, 0, 280, 28);
    expect(slice.start).toBe(0);
    expect(slice.height).toBe(28000);
    expect(slice.end).toBeGreaterThan(8);
    expect(slice.end).toBeLessThan(80);
    const mid = virtualSlice(1000, 2800, 280, 28);
    expect(mid.offset).toBe(mid.start * 28);
    expect(mid.start).toBeLessThan(100);
    expect(mid.end).toBeGreaterThan(100);
    expect(mid.end - mid.start).toBeLessThan(40);
  });
});

describe('HitSession', () => {
  it('aborts the previous signal when the query, flags, or context change', () => {
    const session = new HitSession();
    const first = session.begin(query('cat'));
    const second = session.begin(query('dog'));
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(session.current(first.generation)).toBe(false);
    expect(session.current(second.generation)).toBe(true);

    const flagged = session.begin(query('dog', { regex: true }));
    expect(second.signal.aborted).toBe(true);
    const cased = session.begin(query('dog', { regex: true, matchCase: true }));
    expect(flagged.signal.aborted).toBe(true);
    const longer = session.begin(query('dog', { regex: true, matchCase: true, context: 'long' }));
    expect(cased.signal.aborted).toBe(true);

    const same = session.begin(query('dog', { regex: true, matchCase: true, context: 'long' }));
    expect(longer.signal.aborted).toBe(false);
    expect(same.generation).toBe(longer.generation);
    expect(same.signal).toBe(longer.signal);
  });

  it('drops a hit page that arrives after the query changed', async () => {
    const session = new HitSession();
    const first = session.begin(query('one'));
    let resolve: (value: { total: number; hits: HitSnippet[] }) => void = () => undefined;
    const pending = new Promise<{ total: number; hits: HitSnippet[] }>((res) => {
      resolve = res;
    });
    const got = acceptHits(session, first.generation, pending);
    session.begin(query('two'));
    resolve({ total: 1, hits: [snip(0)] });
    await expect(got).resolves.toBeNull();
  });

  it('keeps a hit page for the generation that is still current', async () => {
    const session = new HitSession();
    const first = session.begin(query('one'));
    const page = { total: 1, hits: [snip(4, 'before ', 'cat', ' after')] };
    await expect(acceptHits(session, first.generation, Promise.resolve(page))).resolves.toEqual(page);
  });
});

describe('stepHit', () => {
  const files = [file('a.html', 'a'), file('b.html', 'b'), file('c.html', 'c')];
  const loaded = new Map<string, HitSnippet[]>([
    [fileKey(files[0]), [snip(0), snip(1)]],
    [fileKey(files[1]), [snip(0), snip(3)]],
    [fileKey(files[2]), [snip(7)]],
  ]);
  const hitsFor = (item: FileRef) => loaded.get(fileKey(item)) ?? null;

  it('moves through hits and into the next and previous file', () => {
    expect(stepHit(files, { fileKey: fileKey(files[0]), index: 0 }, 1, hitsFor)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[0]), index: 1 },
    });
    expect(stepHit(files, { fileKey: fileKey(files[0]), index: 1 }, 1, hitsFor)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[1]), index: 0 },
    });
    expect(stepHit(files, { fileKey: fileKey(files[1]), index: 0 }, -1, hitsFor)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[0]), index: 1 },
    });
    expect(stepHit(files, { fileKey: fileKey(files[1]), index: 3 }, 1, hitsFor)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[2]), index: 7 },
    });
  });

  it('asks to load the next file when its hits are not in yet', () => {
    const partial = new Map(loaded);
    partial.delete(fileKey(files[1]));
    const hits = (item: FileRef) => (partial.has(fileKey(item)) ? partial.get(fileKey(item))! : null);
    expect(stepHit(files, { fileKey: fileKey(files[0]), index: 1 }, 1, hits)).toEqual({
      type: 'load',
      fileKey: fileKey(files[1]),
      file: files[1],
      then: 'first',
    });
    expect(stepHit(files, { fileKey: fileKey(files[2]), index: 7 }, -1, hits)).toEqual({
      type: 'load',
      fileKey: fileKey(files[1]),
      file: files[1],
      then: 'last',
    });
  });

  it('skips a file that loaded with no hits and stays put at the ends', () => {
    const withGap = new Map<string, HitSnippet[] | null>([
      [fileKey(files[0]), [snip(0)]],
      [fileKey(files[1]), []],
      [fileKey(files[2]), [snip(2)]],
    ]);
    const hits = (item: FileRef) => withGap.get(fileKey(item)) ?? null;
    expect(stepHit(files, { fileKey: fileKey(files[0]), index: 0 }, 1, hits)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[2]), index: 2 },
    });
    expect(stepHit(files, { fileKey: fileKey(files[0]), index: 0 }, -1, hits)).toEqual({
      type: 'stay',
      cursor: { fileKey: fileKey(files[0]), index: 0 },
    });
  });

  it('waits for the rest of a file before crossing into the next one', () => {
    const step = stepHit(
      files,
      { fileKey: fileKey(files[0]), index: 1 },
      1,
      hitsFor,
      (item) => item.rel !== 'a.html',
    );
    expect(step).toEqual({
      type: 'load',
      fileKey: fileKey(files[0]),
      file: files[0],
      then: 'after',
      afterIndex: 1,
    });
    expect(hitAfter(loaded.get(fileKey(files[0]))!, 1, 'after')).toBeNull();
    expect(hitAfter([snip(0), snip(1), snip(2)], 1, 'after')).toMatchObject({ index: 2 });
    expect(hitAfter([snip(4), snip(9)], 0, 'first')?.index).toBe(4);
    expect(hitAfter([snip(4), snip(9)], 0, 'last')?.index).toBe(9);
  });

  it('starts from the first or last file when nothing is selected', () => {
    expect(stepHit(files, null, 1, hitsFor)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[0]), index: 0 },
    });
    expect(stepHit(files, null, -1, hitsFor)).toEqual({
      type: 'move',
      cursor: { fileKey: fileKey(files[2]), index: 7 },
    });
  });
});

describe('hit keys', () => {
  it('maps arrows, Enter, and Escape and ignores other keys', () => {
    expect(hitKeyAction('ArrowUp')).toBe('prev');
    expect(hitKeyAction('ArrowDown')).toBe('next');
    expect(hitKeyAction('Enter')).toBe('open');
    expect(hitKeyAction('Escape')).toBe('escape');
    expect(hitKeyAction('Home')).toBe('ignore');
    expect(hitKeyAction('a')).toBe('ignore');
  });

  it('handles keys only when focus is in the hit list or peek body', () => {
    expect(isHitFocusTarget(closestStub('hit-row'))).toBe(true);
    expect(isHitFocusTarget(closestStub('hit-list'))).toBe(true);
    expect(isHitFocusTarget(closestStub('hits-more'))).toBe(true);
    expect(isHitFocusTarget(closestStub('peek-body'))).toBe(true);
    expect(isHitFocusTarget(closestStub('peek-collapse'))).toBe(false);
    expect(isHitFocusTarget(closestStub('peek-resize'))).toBe(false);
    expect(isHitFocusTarget(closestStub('hits-toggle'))).toBe(false);
    expect(isHitFocusTarget(closestStub('tree-row'))).toBe(false);
    expect(isHitFocusTarget(null)).toBe(false);
  });
});

describe('search panel settings', () => {
  it('reads and normalizes the server settings', () => {
    expect(readSearchPanel({ search_context: 'short', search_all_hits: true })).toEqual({
      search_context: 'short',
      search_all_hits: true,
    });
    expect(readSearchPanel({ search_context: 'huge', search_all_hits: 'yes' })).toEqual({
      search_context: 'medium',
      search_all_hits: false,
    });
    expect(readSearchPanel(null)).toEqual({ search_context: 'medium', search_all_hits: false });
  });

  it('persists context and All hits through the server patch, not localStorage', () => {
    const saved: unknown[] = [];
    const local: string[] = [];
    persistSearchPanel(
      { search_context: 'long', search_all_hits: true },
      (body) => saved.push(body),
      { setItem: (key) => local.push(key) },
    );
    expect(saved).toEqual([{ search_context: 'long', search_all_hits: true }]);
    const body = saved[0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('projects_epoch');
    expect(body).not.toHaveProperty('bookmarks_epoch');
    expect(local).toEqual([]);
  });
});

describe('locateHit', () => {
  const text = 'alpha cat beta and alpha cat gamma';

  it('keeps the mark when its surrounding text matches', () => {
    const plan = locateHit({
      isPdf: false,
      index: 1,
      hit: { before: 'alpha ', match: 'cat', after: ' beta' },
      markAtIndex: { before: 'alpha ', match: 'cat', after: ' beta' },
      documentText: '',
    });
    expect(plan).toEqual({ method: 'mark', index: 1 });
  });

  it('falls back to findQuote when the mark’s before/after do not match', () => {
    const hit = { before: 'and alpha ', match: 'cat', after: ' gamma' };
    const anchor = hitFallbackAnchor(hit);
    const direct = findQuote(text, anchor.quote, anchor.prefix, anchor.suffix, null);
    const plan = locateHit({
      isPdf: false,
      index: 0,
      hit,
      markAtIndex: { before: 'alpha ', match: 'cat', after: ' beta' },
      documentText: text,
    });
    expect(plan.method).toBe('quote');
    expect(direct).not.toBeNull();
    if (plan.method === 'quote' && direct) {
      expect(plan).toEqual({ method: 'quote', start: direct.start, end: direct.end });
      expect(text.slice(plan.start, plan.end)).toBe('cat');
      expect(plan.start).toBe(text.lastIndexOf('cat'));
    }
  });

  it('uses the PDF page and does not search the text', () => {
    expect(
      locateHit({
        isPdf: true,
        page: 4,
        index: 2,
        hit: { before: 'and alpha ', match: 'cat', after: ' gamma' },
        markAtIndex: null,
        documentText: text,
      }),
    ).toEqual({ method: 'page', page: 4 });
  });

  it('reports none when the mark disagrees and the quote is not in the document', () => {
    expect(
      locateHit({
        isPdf: false,
        index: 0,
        hit: { before: 'zzzz ', match: 'missing', after: ' yyyy' },
        markAtIndex: { before: 'alpha ', match: 'cat', after: ' beta' },
        documentText: text,
      }),
    ).toEqual({ method: 'none' });
  });

  it('treats a shared tail of the server context as the same place', () => {
    expect(contextsAgree({ before: 'alpha cat ', after: ' gamma end' }, { before: 'xx alpha cat ', after: ' gamma end yy' })).toBe(
      true,
    );
    expect(contextsAgree({ before: 'and alpha ', after: ' gamma' }, { before: 'alpha ', after: ' beta' })).toBe(false);
  });
});

describe('panel hit cap', () => {
  const files = [file('a.html', 'a'), file('b.html', 'b')];

  function many(count: number): HitSnippet[] {
    return Array.from({ length: count }, (_, index) => snip(index));
  }

  it('slices to the first 200 and computes the remaining count', () => {
    expect(PANEL_HIT_CAP).toBe(200);
    const hits = many(250);
    const shown = panelHits(hits);
    expect(shown).toHaveLength(200);
    expect(shown[0].index).toBe(0);
    expect(shown[199].index).toBe(199);
    expect(shown.some((hit) => hit.index >= 200)).toBe(false);
    expect(panelHits(many(40))).toHaveLength(40);
    expect(remainingHitCount(32000)).toBe(31800);
    expect(remainingHitCount(500)).toBe(300);
    expect(remainingHitCount(201)).toBe(1);
    expect(remainingHitCount(200)).toBe(0);
    expect(remainingHitCount(0)).toBe(0);
    expect(hitsFillPanel({ hits: many(200), total: 32000 })).toBe(true);
    expect(hitsFillPanel({ hits: many(12), total: 12 })).toBe(true);
    expect(hitsFillPanel({ hits: many(12), total: 40 })).toBe(false);
  });

  it('words the note as remaining N, and N+ when the server count is capped', () => {
    expect(remainingHitsLabel(32000, true)).toBe('Open the file to see the remaining 31800+');
    expect(remainingHitsLabel(500, false)).toBe('Open the file to see the remaining 300');
    expect(remainingHitsLabel(201, true)).toBe('Open the file to see the remaining 1+');
    expect(remainingHitsLabel(200, false)).toBeNull();
    expect(remainingHitsLabel(200, true)).toBeNull();
    expect(remainingHitsLabel(0, false)).toBeNull();
  });

  it('adds one note row per over-cap file in the all-hits list', () => {
    const states = new Map<string, FileHitState>([
      [fileKey(files[0]), { status: 'ready', total: 32000, hits: many(240), capped: true }],
      [fileKey(files[1]), { status: 'ready', total: 3, hits: [snip(0), snip(1), snip(2)] }],
    ]);
    const rows = groupAllHits(files, states);
    const hitsA = rows.filter((row) => row.kind === 'hit' && row.file.rel === 'a.html');
    expect(hitsA).toHaveLength(200);
    expect(hitsA[199]).toMatchObject({ kind: 'hit', hit: { index: 199 } });
    const notes = rows.filter((row) => row.kind === 'more');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      kind: 'more',
      file: { rel: 'a.html' },
      label: 'Open the file to see the remaining 31800+',
    });
    const noteAt = rows.findIndex((row) => row.kind === 'more');
    expect(rows[noteAt - 1]).toMatchObject({ kind: 'hit', hit: { index: 199 } });
    expect(rows[noteAt + 1]).toMatchObject({ kind: 'head', file: { rel: 'b.html' } });
    expect(rows.filter((row) => row.kind === 'hit' && row.file.rel === 'b.html')).toHaveLength(3);
    expect(rowIndexForHit(rows, fileKey(files[1]), 0)).toBe(noteAt + 2);
  });

  it('moves Down from hit 200 to the next file and Up back, skipping the note', () => {
    const loaded = new Map<string, HitSnippet[]>([
      [fileKey(files[0]), many(250)],
      [fileKey(files[1]), [snip(0), snip(4)]],
    ]);
    const hitsFor = (item: FileRef) => loaded.get(fileKey(item)) ?? null;
    const rows = groupAllHits(files, new Map([
      [fileKey(files[0]), { status: 'ready', total: 250, hits: many(250) }],
      [fileKey(files[1]), { status: 'ready', total: 2, hits: [snip(0), snip(4)] }],
    ]));
    const noteAt = rows.findIndex((row) => row.kind === 'more');
    const from = rowIndexForHit(rows, fileKey(files[0]), 199);
    const to = rowIndexForHit(rows, fileKey(files[1]), 0);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(noteAt).toBe(from + 1);
    expect(to).toBeGreaterThan(noteAt);

    const down = stepHit(files, { fileKey: fileKey(files[0]), index: 199 }, 1, hitsFor, () => false);
    expect(down).toEqual({ type: 'move', cursor: { fileKey: fileKey(files[1]), index: 0 } });
    const up = stepHit(files, { fileKey: fileKey(files[1]), index: 0 }, -1, hitsFor);
    expect(up).toEqual({ type: 'move', cursor: { fileKey: fileKey(files[0]), index: 199 } });

    const downFromNote = stepHit(files, { fileKey: fileKey(files[0]), index: -1 }, 1, hitsFor, () => true, true);
    const upFromNote = stepHit(files, { fileKey: fileKey(files[0]), index: -1 }, -1, hitsFor, () => true, true);
    expect(downFromNote).toEqual({ type: 'move', cursor: { fileKey: fileKey(files[1]), index: 0 } });
    expect(upFromNote).toEqual({ type: 'move', cursor: { fileKey: fileKey(files[0]), index: 199 } });
    for (const step of [down, up, downFromNote, upFromNote]) {
      expect(step.type).toBe('move');
      if (step.type !== 'move') continue;
      const landed = rows.find(
        (row) => row.kind === 'hit' && fileKey(row.file) === step.cursor.fileKey && row.hit.index === step.cursor.index,
      );
      expect(landed?.kind).toBe('hit');
    }

    expect(hitActivation('open', true)).toBe('open-file');
    expect(hitActivation('open', false)).toBe('open-hit');
    expect(hitActivation('next', true)).toBe('move-next');
    expect(hitActivation('prev', true)).toBe('move-prev');
  });

  it('stops requesting hit pages once 200 hits are in hand', async () => {
    const calls: Array<{ offset: number; limit: number }> = [];
    const pages: HitSnippet[][] = [];
    await collectHits(async (offset, limit) => {
      calls.push({ offset, limit });
      expect(offset).toBeLessThan(PANEL_HIT_CAP);
      expect(limit).toBeLessThanOrEqual(PANEL_HIT_CAP - offset);
      const page = many(80).map((hit, i) => snip(offset + i));
      return { total: 5000, hits: page.slice(0, limit), capped: false };
    }, (hits) => {
      pages.push(hits.map((hit) => snip(hit.index)));
    });
    expect(calls).toEqual([
      { offset: 0, limit: 200 },
      { offset: 80, limit: 120 },
      { offset: 160, limit: 40 },
    ]);
    const lastPage = pages.at(-1);
    expect(lastPage).toHaveLength(200);
    expect(lastPage?.[199]?.index).toBe(199);
    expect(calls.some((call) => call.offset >= 200)).toBe(false);
  });

  it('a 450-hit file gives 200 rows plus the note', async () => {
    const store = Array.from({ length: 450 }, (_, i) => ({ index: i, before: '', match: 'lantern', after: '' }));
    let last: { hits: unknown[]; total: number; capped: boolean } | null = null;
    await collectHits(
      async (offset, limit) => ({ total: 450, hits: store.slice(offset, offset + limit) as never, capped: false }),
      (hits, total, capped) => {
        last = { hits, total, capped };
      },
    );
    expect(last!.hits).toHaveLength(200);
    expect(remainingHitsLabel(last!.total, last!.capped)).toBe('Open the file to see the remaining 250');
  });

  it('keeps a short file on one page and preserves a capped total', async () => {
    const calls: number[] = [];
    let last: { total: number; count: number; capped: boolean } | null = null;
    await collectHits(
      async (offset, limit) => {
        calls.push(offset);
        expect(limit).toBeLessThanOrEqual(200);
        return { total: 32000, hits: many(200), capped: true };
      },
      (hits, total, capped) => {
        last = { total, count: hits.length, capped };
      },
    );
    expect(calls).toEqual([0]);
    expect(last).toEqual({ total: 32000, count: 200, capped: true });
  });
});

describe('formatHitCount', () => {
  it('shows N+ when the hit list is capped', () => {
    expect(formatHitCount(12, false)).toBe('12');
    expect(formatHitCount(32000, true)).toBe('32000+');
    expect(formatHitCount(0, false)).toBe('0');
  });
});

describe('openFileMatchCount', () => {
  it('uses the server capped flag and does not invent one from the count', () => {
    expect(openFileMatchCount(12, false)).toEqual({ match_count: 12, capped: false });
    expect(openFileMatchCount(32000, true)).toEqual({ match_count: 32000, capped: true });
    expect(openFileMatchCount(32000, false)).toEqual({ match_count: 32000, capped: false });
    expect(openFileMatchCount(32000, undefined)).toEqual({ match_count: 32000, capped: false });
    expect(openFileMatchCount(3, true)).toEqual({ match_count: 3, capped: true });
  });
});

describe('peek settings', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads and clamps the server peek settings', () => {
    expect(readPeekSettings(null)).toEqual({ search_peek_height: 160, search_peek_collapsed: false });
    expect(readPeekSettings({ search_peek_height: 10, search_peek_collapsed: 'yes' })).toEqual({
      search_peek_height: 72,
      search_peek_collapsed: false,
    });
    expect(readPeekSettings({ search_peek_height: 200, search_peek_collapsed: true })).toEqual({
      search_peek_height: 200,
      search_peek_collapsed: true,
    });
  });

  it('saves peek height and collapsed on the server, not localStorage', () => {
    const saved: unknown[] = [];
    const local: string[] = [];
    persistPeekSettings(
      { search_peek_height: 9999, search_peek_collapsed: true },
      (body) => saved.push(body),
      { setItem: (key) => local.push(key) },
    );
    expect(saved).toEqual([{ search_peek_height: 420, search_peek_collapsed: true }]);
    const body = saved[0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('projects_epoch');
    expect(body).not.toHaveProperty('bookmarks_epoch');
    expect(local).toEqual([]);
  });

  it('debounces drag saves and flushes on pointerup', () => {
    vi.useFakeTimers();
    const saved: unknown[] = [];
    const saver = createPeekSaver((body) => saved.push(body), 300);
    saver.drag({ search_peek_height: 180, search_peek_collapsed: false });
    saver.drag({ search_peek_height: 200, search_peek_collapsed: false });
    vi.advanceTimersByTime(299);
    expect(saved).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(saved).toEqual([{ search_peek_height: 200, search_peek_collapsed: false }]);
    saver.drag({ search_peek_height: 220, search_peek_collapsed: false });
    saver.flush({ search_peek_height: 240, search_peek_collapsed: true });
    expect(saved).toEqual([
      { search_peek_height: 200, search_peek_collapsed: false },
      { search_peek_height: 240, search_peek_collapsed: true },
    ]);
    vi.advanceTimersByTime(300);
    expect(saved).toHaveLength(2);
  });
});

describe('displayHitText', () => {
  it('shows a PDF form feed as a line break in the peek and strips it on one line', () => {
    expect(displayHitText('tail\fHEAD', true)).toBe('tail\nHEAD');
    expect(displayHitText('\fHEAD of the page', true)).toBe('\nHEAD of the page');
    expect(displayHitText('tail\fHEAD', false)).toBe('tail HEAD');
    expect(displayHitText('\ftop of page', false)).toBe(' top of page');
    expect(displayHitText('tail\fHEAD', true)).not.toContain('\f');
    expect(displayHitText('tail\fHEAD', false)).not.toContain('\f');
    expect(displayHitText('alpha\u2028beta', true)).toBe('alpha\nbeta');
    expect(displayHitText('alpha\u2028beta', false)).toBe('alpha beta');
    expect(displayHitText('alpha\u2028beta', false)).not.toContain('\u2028');
  });
});

describe('rowIndexForHit', () => {
  it('finds the hit row under its file heading', () => {
    const files = [file('a.html'), file('b.html')];
    const states = new Map<string, FileHitState>([
      [fileKey(files[0]), { status: 'ready', total: 1, hits: [snip(0)] }],
      [fileKey(files[1]), { status: 'ready', total: 2, hits: [snip(1), snip(5)] }],
    ]);
    const rows = groupAllHits(files, states);
    expect(rowIndexForHit(rows, fileKey(files[1]), 5)).toBe(4);
    expect(rowIndexForHit(rows, fileKey(files[0]), 0)).toBe(1);
  });
});

describe('expand all', () => {
  function wait(ms = 0): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function treeWithCounts(): TreeNode[] {
    return [
      {
        name: 'guides',
        rel: 'guides',
        kind: 'dir',
        root_id: 'r',
        root_path: '/docs',
        children: [
          { name: 'a.html', rel: 'guides/a.html', kind: 'file', root_id: 'r', root_path: '/docs', match_count: 2 },
          { name: 'skip.txt', rel: 'guides/skip.txt', kind: 'file', root_id: 'r', root_path: '/docs', match_count: 0 },
        ],
      },
      { name: 'b.html', rel: 'b.html', kind: 'file', root_id: 'r', root_path: '/docs', match_count: 12, capped: true },
      { name: 'plain.html', rel: 'plain.html', kind: 'file', root_id: 'r', root_path: '/docs' },
    ];
  }

  it('opens matching files and collapse clears them', () => {
    const files = filesToExpand(treeWithCounts());
    expect(files.map((item) => item.rel)).toEqual(['guides/a.html', 'b.html']);
    expect(files[1].capped).toBe(true);
    const opened = expandAllState({ 'r:kept': true }, files);
    expect(opened).toEqual({
      'r:kept': true,
      'r:guides/a.html': true,
      'r:b.html': true,
    });
    expect(collapseAllState()).toEqual({});
  });

  it('keeps at most the concurrency limit in flight, then finishes every item', async () => {
    let active = 0;
    let peak = 0;
    const seen: number[] = [];
    const gates: Array<() => void> = [];
    const items = Array.from({ length: 10 }, (_, i) => i);
    const pending = runTaskPool(
      items,
      async (item) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => gates.push(resolve));
        active -= 1;
        seen.push(item);
      },
      { concurrency: 4 },
    );
    expect(active).toBe(4);
    expect(peak).toBe(4);
    while (seen.length < items.length) {
      expect(active).toBeLessThanOrEqual(4);
      const batch = gates.splice(0, gates.length);
      expect(batch.length).toBeGreaterThan(0);
      expect(batch.length).toBeLessThanOrEqual(4);
      for (const release of batch) release();
      await wait();
    }
    const result = await pending;
    expect(result).toEqual({ started: 10, finished: 10, cancelled: false });
    expect(peak).toBe(4);
    expect(seen.slice().sort((a, b) => a - b)).toEqual(items);
  });

  it('stops the queue when the signal aborts and wakes in-flight tasks', async () => {
    const ac = new AbortController();
    let active = 0;
    let peak = 0;
    const started: number[] = [];
    const pending = runTaskPool(
      Array.from({ length: 15 }, (_, i) => i),
      async (item, _index, signal) => {
        active += 1;
        peak = Math.max(peak, active);
        started.push(item);
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        active -= 1;
      },
      { concurrency: 5, signal: ac.signal },
    );
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(5);
    expect(active).toBe(5);
    ac.abort();
    await expect(pending).resolves.toEqual({ started: 5, finished: 5, cancelled: true });
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(5);
  });

  it('uses a default pool of 4 to 6 and does not start work that is already cancelled', async () => {
    expect(EXPAND_ALL_CONCURRENCY).toBeGreaterThanOrEqual(4);
    expect(EXPAND_ALL_CONCURRENCY).toBeLessThanOrEqual(6);
    const ac = new AbortController();
    let peak = 0;
    let active = 0;
    const pending = runTaskPool(
      Array.from({ length: 20 }, (_, i) => i),
      async (_item, _index, signal) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        active -= 1;
      },
      { signal: ac.signal },
    );
    expect(active).toBe(EXPAND_ALL_CONCURRENCY);
    expect(peak).toBe(EXPAND_ALL_CONCURRENCY);
    ac.abort();
    const result = await pending;
    expect(result.started).toBe(EXPAND_ALL_CONCURRENCY);
    expect(result.cancelled).toBe(true);

    const done = new AbortController();
    done.abort();
    let calls = 0;
    await expect(
      runTaskPool([1, 2, 3], async () => {
        calls += 1;
      }, { signal: done.signal }),
    ).resolves.toEqual({ started: 0, finished: 0, cancelled: true });
    expect(calls).toBe(0);
    await expect(runTaskPool([], async () => {
      calls += 1;
    })).resolves.toEqual({ started: 0, finished: 0, cancelled: false });
    expect(calls).toBe(0);
  });

  it('still runs the other items when one task fails', async () => {
    const seen: number[] = [];
    const pending = runTaskPool([1, 2, 3], async (item) => {
      seen.push(item);
      if (item === 2) throw new Error('boom');
    }, { concurrency: 1 });
    await expect(pending).rejects.toThrow('boom');
    expect(seen).toEqual([1, 2, 3]);
  });

  it('aborts the linked signal when either parent aborts', () => {
    const first = new AbortController();
    const second = new AbortController();
    const linked = linkAbortSignals([first.signal, second.signal]);
    expect(linked.signal.aborted).toBe(false);
    second.abort();
    expect(linked.signal.aborted).toBe(true);
    first.abort();
    const prior = new AbortController();
    prior.abort();
    expect(linkAbortSignals([prior.signal, first.signal]).signal.aborted).toBe(true);
  });
});

describe('rowBefore', () => {
  it('keeps the tail of long text before the match so the term stays visible', () => {
    const long = 'Alpha paragraph one mentions the quick brown fox and then some more words before ';
    const out = rowBefore(long);
    expect(out.startsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(26);
    expect(long.endsWith(out.slice(1))).toBe(true);
  });
  it('leaves short text alone and strips form feeds', () => {
    expect(rowBefore('short ')).toBe('short ');
    expect(rowBefore('page one\fpage two')).not.toContain('\f');
  });
});
