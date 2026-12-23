// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { activeTocId, centerScrollDelta, scrollIntoContainer, tocOpenMark, tocOpenPlan, tocOpenReady } from './tocSync';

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

function stubScroll(el: HTMLElement, cssHeight: number, scrollHeight: number, scrollTop: number) {
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: cssHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: cssHeight });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  el.scrollTop = scrollTop;
}

describe('TOC sync after a search hit', () => {
  it('centers an off-screen entry below the pane and does not scroll the document', () => {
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
    stubScroll(toc, 180, 4000, 0);

    scrollIntoContainer(toc, item);

    // Item center 652, pane center 90.
    expect(centerScrollDelta(rect(0, 180), rect(640, 24))).toBe(562);
    expect(toc.scrollTop).toBe(562);
    expect(documentScroller.scrollTop).toBe(1500);
  });

  it('centers an off-screen entry above the pane', () => {
    const toc = document.createElement('div');
    const item = document.createElement('button');
    toc.append(item);
    toc.getBoundingClientRect = () => rect(0, 180);
    item.getBoundingClientRect = () => rect(-400, 24);
    stubScroll(toc, 180, 4000, 600);

    scrollIntoContainer(toc, item);

    // Item center -388, pane center 90, delta -478. 600 - 478 = 122.
    expect(centerScrollDelta(rect(0, 180), rect(-400, 24))).toBe(-478);
    expect(toc.scrollTop).toBe(122);
  });

  it('centers an already-visible entry near the top edge', () => {
    const toc = document.createElement('div');
    const item = document.createElement('button');
    toc.append(item);
    toc.getBoundingClientRect = () => rect(10, 200);
    item.getBoundingClientRect = () => rect(12, 20);
    stubScroll(toc, 200, 4000, 200);

    scrollIntoContainer(toc, item);

    // Item center 22, pane center 110, delta -88. 200 - 88 = 112.
    expect(centerScrollDelta(rect(10, 200), rect(12, 20))).toBe(-88);
    expect(toc.scrollTop).toBe(112);
  });

  it('centers an already-visible entry near the bottom edge', () => {
    const toc = document.createElement('div');
    const item = document.createElement('button');
    toc.append(item);
    toc.getBoundingClientRect = () => rect(10, 200);
    item.getBoundingClientRect = () => rect(180, 20);
    stubScroll(toc, 200, 4000, 40);

    scrollIntoContainer(toc, item);

    // Item center 190, pane center 110, delta 80. 40 + 80 = 120.
    expect(centerScrollDelta(rect(10, 200), rect(180, 20))).toBe(80);
    expect(toc.scrollTop).toBe(120);
  });

  it('clamps scrollTop at 0 when centering would scroll above the top', () => {
    const toc = document.createElement('div');
    const item = document.createElement('button');
    toc.append(item);
    toc.getBoundingClientRect = () => rect(0, 200);
    item.getBoundingClientRect = () => rect(30, 20);
    stubScroll(toc, 200, 4000, 10);

    scrollIntoContainer(toc, item);

    // Item center 40, pane center 100, delta -60. 10 - 60 clamps to 0.
    expect(toc.scrollTop).toBe(0);
  });

  it('clamps scrollTop at maxScroll when centering would scroll past the bottom', () => {
    const toc = document.createElement('div');
    const item = document.createElement('button');
    toc.append(item);
    toc.getBoundingClientRect = () => rect(0, 180);
    item.getBoundingClientRect = () => rect(640, 24);
    stubScroll(toc, 180, 400, 100);

    scrollIntoContainer(toc, item);

    // Delta 562 would land at 662. maxScroll is 400 - 180 = 220.
    expect(toc.scrollTop).toBe(220);
  });
});
