// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HIGHLIGHT_NAME,
  anchorFromRange,
  buildTextIndex,
  captureHtmlReading,
  clearHighlights,
  handleBookmarkShortcut,
  paintHighlights,
  refreshHighlights,
  resolveInDocument,
  restoreHtmlReading,
  watchHighlights,
  type HighlightTarget,
} from './anchor';

const PAGE = `
  <h1 id="intro">Introduction</h1>
  <p>The quick brown fox jumps over the lazy dog.</p>
  <h2 id="part">Part two</h2>
  <p>Some <b>bold words</b> and   more   text here. The quick brown fox again.</p>
  <script>var hidden = "The quick brown fox";</script>
`;

function setPage(html = PAGE) {
  document.body.innerHTML = html;
}

function selectText(text: string, nth = 0): Range {
  const index = buildTextIndex(document.body);
  let at = -1;
  for (let i = 0; i <= nth; i++) at = index.text.indexOf(text, at + 1);
  const r = document.createRange();
  r.setStart(index.nodes[index.posNode[at]], index.posOffset[at]);
  const last = at + text.length - 1;
  r.setEnd(index.nodes[index.posNode[last]], index.posOffset[last] + 1);
  return r;
}

type FakeHighlight = { ranges: Range[] };

function installHighlightApi() {
  const registry = new Map<string, FakeHighlight>();
  class Highlight {
    ranges: Range[];
    constructor(...ranges: Range[]) {
      this.ranges = ranges;
    }
  }
  const w = window as unknown as { Highlight?: unknown; CSS: { highlights?: unknown } };
  w.Highlight = Highlight;
  if (!w.CSS) (window as unknown as { CSS: object }).CSS = {};
  (w.CSS as { highlights?: unknown }).highlights = registry;
  return registry;
}

function removeHighlightApi() {
  const w = window as unknown as { Highlight?: unknown; CSS?: { highlights?: unknown } };
  delete w.Highlight;
  if (w.CSS) delete w.CSS.highlights;
}

afterEach(() => {
  clearHighlights(document);
  removeHighlightApi();
  document.documentElement.style.removeProperty('zoom');
});

describe('anchors in a real DOM', () => {
  it('captures quote, context and the heading before the selection, skipping script text', () => {
    setPage();
    const index = buildTextIndex(document.body);
    expect(index.text).not.toContain('hidden');
    const anchor = anchorFromRange(document, selectText('bold words and more'), 123)!;
    expect(anchor.quote).toBe('bold words and more');
    expect(anchor.prefix.endsWith('Some ')).toBe(true);
    expect(anchor.suffix.startsWith(' text here')).toBe(true);
    expect(anchor.heading_id).toBe('part');
    expect(anchor.heading_text).toBe('Part two');
    expect(anchor.doc_mtime).toBe(123);
  });

  it('re-finds the second of two repeated passages by its context', () => {
    setPage();
    const anchor = anchorFromRange(document, selectText('The quick brown fox', 1), 1)!;
    const res = resolveInDocument(document, 'passage', anchor, 1);
    expect(res.status).toBe('exact');
    expect(res.method).toBe('quote');
    expect(res.range?.toString()).toBe('The quick brown fox');
    expect(res.range?.startContainer.parentElement?.closest('p')?.textContent).toContain('again');
  });

  it('quote -> heading id -> heading text -> fraction when the document changes', () => {
    setPage();
    const anchor = anchorFromRange(document, selectText('bold words'), 1)!;
    setPage(PAGE.replace('bold words', 'strong words'));
    expect(resolveInDocument(document, 'passage', anchor, 2)).toMatchObject({ method: 'heading_id', status: 'approximate' });
    setPage(PAGE.replace('bold words', 'x').replace('id="part"', 'id="renamed"'));
    const byText = resolveInDocument(document, 'passage', anchor, 2);
    expect(byText).toMatchObject({ method: 'heading_text', status: 'approximate' });
    expect(byText.element?.textContent).toBe('Part two');
    setPage('<p>nothing like it</p>');
    expect(resolveInDocument(document, 'passage', anchor, 2)).toMatchObject({ method: 'fraction', status: 'changed' });
  });
});

describe('permanent highlights', () => {
  const target = (status: HighlightTarget['status'], quoteText = 'bold words'): HighlightTarget => ({
    id: 'b1',
    kind: 'passage',
    status,
    anchor: anchorFromRange(document, selectText(quoteText), 5)!,
  });

  it('uses the CSS Highlight API for exact passages', () => {
    const registry = installHighlightApi();
    setPage();
    const t = target('exact');
    const res = refreshHighlights(document, [t], 5);
    expect(res[0].highlighted).toBe(true);
    const hl = registry.get(HIGHLIGHT_NAME)!;
    expect(hl.ranges.map((r) => r.toString())).toEqual(['bold words']);
    expect(document.querySelector('mark')).toBeNull(); // no DOM changes in the CSS path
    expect(document.getElementById('lhr-bookmark-style')?.textContent).toContain(`::highlight(${HIGHLIGHT_NAME})`);
  });

  it('does not highlight approximate, changed or spot bookmarks', () => {
    const registry = installHighlightApi();
    setPage();
    const approx = target('approximate');
    const changed = { ...target('changed'), id: 'b2' };
    const spot: HighlightTarget = { ...target('exact'), id: 'b3', kind: 'spot' };
    const res = refreshHighlights(document, [approx, changed, spot], 5);
    expect(res.every((r) => !r.highlighted)).toBe(true);
    expect(registry.has(HIGHLIGHT_NAME)).toBe(false);
  });

  it('does not highlight an exact bookmark whose quote is gone', () => {
    const registry = installHighlightApi();
    setPage();
    const t = target('exact');
    setPage(PAGE.replace('bold words', 'other'));
    const res = refreshHighlights(document, [t], 6);
    expect(res[0]).toMatchObject({ highlighted: false });
    expect(res[0].resolution.status).toBe('approximate');
    expect(registry.has(HIGHLIGHT_NAME)).toBe(false);
  });

  it('follows zoom: the highlight is range-based, so a zoom change keeps the same ranges', () => {
    const registry = installHighlightApi();
    setPage();
    refreshHighlights(document, [target('exact')], 5);
    const before = registry.get(HIGHLIGHT_NAME)!.ranges[0];
    document.documentElement.style.setProperty('zoom', '1.75');
    const after = registry.get(HIGHLIGHT_NAME)!.ranges[0];
    expect(after).toBe(before);
    expect(after.toString()).toBe('bold words');
    expect(document.querySelectorAll('[style*="position"]').length).toBe(0); // no overlay boxes to re-place
  });

  it('repaints at most about once a second, leading then trailing', async () => {
    vi.useFakeTimers();
    try {
      const registry = installHighlightApi();
      setPage();
      const t = target('exact');
      let paints = 0;
      const repaint = () => {
        paints += 1;
        refreshHighlights(document, [t], 5);
      };
      const stop = watchHighlights(document, repaint, 1000);
      const p = document.querySelectorAll('p')[1];
      const fresh = document.createElement('p');
      fresh.innerHTML = 'Some <i>bold words</i> and more text here. The quick brown fox again.';
      p.replaceWith(fresh);
      await Promise.resolve();
      await Promise.resolve();
      expect(paints).toBe(1);
      const hl = registry.get(HIGHLIGHT_NAME)!;
      expect(hl.ranges[0].toString()).toBe('bold words');
      expect(fresh.contains(hl.ranges[0].startContainer)).toBe(true);
      for (let i = 0; i < 5; i++) {
        fresh.append(document.createTextNode(' x'));
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(paints).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(paints).toBe(2);
      stop();
      fresh.append(document.createTextNode(' y'));
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(2000);
      expect(paints).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to <mark> wrappers without the Highlight API, and clears cleanly', () => {
    removeHighlightApi();
    setPage();
    const t = target('exact', 'bold words and more');
    const original = document.body.textContent;
    refreshHighlights(document, [t], 5);
    const marks = Array.from(document.querySelectorAll('mark[data-lhr-bookmark]'));
    expect(marks.map((m) => m.textContent).join('')).toBe('bold words and   more');
    expect(document.body.textContent).toBe(original);
    clearHighlights(document);
    expect(document.querySelector('mark[data-lhr-bookmark]')).toBeNull();
    expect(document.body.textContent).toBe(original);
  });

  it('paintHighlights reports which path it used', () => {
    setPage();
    const r = selectText('Part two');
    expect(paintHighlights(document, [])).toBe('none');
    expect(paintHighlights(document, [r])).toBe('marks');
    installHighlightApi();
    expect(paintHighlights(document, [selectText('Introduction')])).toBe('css');
  });
});

describe('resume reading', () => {
  it('lands on the same text after text is inserted above', () => {
    document.body.innerHTML = `
      <h1 id="intro">Introduction</h1>
      <p>Alpha stays above the spot.</p>
      <h2 id="spot">Reading spot</h2>
      <p id="here">UNIQUE_VISIBLE_SENTENCE is the saved place.</p>
      <p>Tail after the spot.</p>
    `;
    // jsdom has no layout: give every text node a line 20px below the previous one,
    // with the saved sentence at the top of the viewport.
    const rangeProto = Range.prototype as unknown as { getClientRects?: () => DOMRect[] };
    const previous = rangeProto.getClientRects;
    const rectFor = (node: Node): DOMRect => {
      const texts: Node[] = [];
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) texts.push(n);
      const here = texts.findIndex((t) => t.textContent?.includes('UNIQUE_VISIBLE_SENTENCE'));
      const top = (texts.indexOf(node) - here) * 20;
      return { top, bottom: top + 18, left: 0, right: 10, width: 10, height: 18, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    };
    rangeProto.getClientRects = function (this: Range) {
      return [rectFor(this.startContainer)];
    };
    try {
      const pos = captureHtmlReading(document, 10, 40);
      expect(pos.quote).toContain('UNIQUE_VISIBLE_SENTENCE');
      expect(pos.heading_id).toBe('spot');
      const extra = document.createElement('p');
      extra.textContent = `INSERTED ABOVE ${'word '.repeat(40)}`;
      document.body.insertBefore(extra, document.body.firstChild);
      const idx = buildTextIndex(document.body);
      const at = Math.min(idx.text.length - 1, Math.round((pos.fraction || 0) * idx.text.length));
      expect(idx.text.slice(at, at + 24)).not.toContain('UNIQUE_VISIBLE_SENTENCE');
      const res = restoreHtmlReading(document, pos, 11);
      expect(res.method).toBe('quote');
      expect(res.range?.toString()).toContain('UNIQUE_VISIBLE_SENTENCE');
    } finally {
      if (previous) rangeProto.getClientRects = previous;
      else delete rangeProto.getClientRects;
    }
  });
});

describe('Ctrl+D inside the document frame', () => {
  it('a real keydown in the frame document is default-prevented', () => {
    const open = vi.fn();
    const onKey = (e: KeyboardEvent) => handleBookmarkShortcut(e, open);
    document.addEventListener('keydown', onKey, true);
    const e = new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    document.removeEventListener('keydown', onKey, true);
    expect(e.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledOnce();
  });
});
