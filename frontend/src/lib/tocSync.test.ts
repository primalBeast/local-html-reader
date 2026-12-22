// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { activeTocId, nearestScrollDelta, scrollIntoContainer, tocOpenMark, tocOpenPlan, tocOpenReady } from './tocSync';

const entries = [
  { id: 'intro', position: 0 },
  { id: 'chapter', position: 480 },
  { id: 'appendix', position: 1200 },
];

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 120,
    width: 120,
    x: 0,
    y: top,
    toJSON() {
      return {};
    },
  } as DOMRect;
}

describe('TOC sync when a file opens', () => {
  it('syncs the active item to a restored non-top position, not the top', () => {
    let plan = tocOpenPlan({ restore: true, search: false });
    expect(tocOpenReady(plan)).toBe(false);
    // The document is still at the top while the saved position is restored.
    expect(activeTocId(entries, 0)).toBe('intro');
    expect(tocOpenReady(plan)).toBe(false);

    plan = tocOpenMark(plan, 'restore');
    expect(tocOpenReady(plan)).toBe(true);
    expect(activeTocId(entries, 700)).toBe('chapter');
  });

  it('waits for both scroll restore and a search jump before the position counts', () => {
    let plan = tocOpenPlan({ restore: true, search: true });
    plan = tocOpenMark(plan, 'restore');
    expect(tocOpenReady(plan)).toBe(false);
    plan = tocOpenMark(plan, 'search');
    expect(tocOpenReady(plan)).toBe(true);
    expect(activeTocId(entries, 700)).toBe('chapter');
  });
});

describe('TOC sync after a search hit', () => {
  it('syncs the active item after the jump and scrolls that entry into view', () => {
    let plan = tocOpenPlan({ restore: false, search: true });
    expect(tocOpenReady(plan)).toBe(false);
    // A restore step that this hit does not use must not release the sync early.
    expect(tocOpenReady(tocOpenMark(plan, 'restore'))).toBe(false);

    plan = tocOpenMark(plan, 'search');
    expect(tocOpenReady(plan)).toBe(true);
    const id = activeTocId(entries, 1500);
    expect(id).toBe('appendix');

    const documentScroller = { scrollTop: 1500 };
    const toc = document.createElement('div');
    const item = document.createElement('button');
    item.dataset.tocId = id ?? '';
    toc.append(item);
    toc.getBoundingClientRect = () => rect(0, 180);
    item.getBoundingClientRect = () => rect(640, 24);
    Object.defineProperty(toc, 'offsetHeight', { configurable: true, value: 180 });
    toc.scrollTop = 0;

    scrollIntoContainer(toc, item);

    expect(toc.scrollTop).toBe(640 + 24 - 180);
    expect(documentScroller.scrollTop).toBe(1500);
    expect(nearestScrollDelta(rect(0, 180), rect(640, 24))).toBe(484);
  });

  it('does not move the TOC scroller when the active entry is already visible', () => {
    const toc = document.createElement('div');
    const item = document.createElement('button');
    toc.append(item);
    toc.getBoundingClientRect = () => rect(10, 200);
    item.getBoundingClientRect = () => rect(40, 20);
    Object.defineProperty(toc, 'offsetHeight', { configurable: true, value: 200 });
    toc.scrollTop = 80;
    scrollIntoContainer(toc, item);
    expect(toc.scrollTop).toBe(80);
  });
});
