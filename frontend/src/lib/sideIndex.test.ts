// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  attachSideIndex,
  clampContentsTarget,
  contentsHoldY,
  contentsLineHold,
  contentsLinkError,
  cssPixelsFromVisual,
  indexMarkY,
  visiblePaneCenter,
} from './sideIndex';

describe('indexMarkY', () => {
  const marks = [
    { content: 0, index: 10 },
    { content: 100, index: 30 },
    { content: 300, index: 80 },
  ];

  it('uses the first index row above the first section', () => {
    expect(indexMarkY(marks, -20)).toBe(10);
  });

  it('sits halfway between two index rows when the midpoint is halfway between those sections', () => {
    expect(indexMarkY(marks, 50)).toBe(20);
    expect(indexMarkY(marks, 200)).toBe(55);
  });

  it('uses the last index row below the last section', () => {
    expect(indexMarkY(marks, 900)).toBe(80);
  });
});

describe('cssPixelsFromVisual', () => {
  it('returns the same value at 100%', () => {
    expect(cssPixelsFromVisual(40, 200, 200)).toBe(40);
    expect(cssPixelsFromVisual(-12, 80, 80)).toBe(-12);
  });

  it('doubles at 50%', () => {
    expect(cssPixelsFromVisual(40, 100, 200)).toBe(80);
    expect(cssPixelsFromVisual(-25, 50, 100)).toBe(-50);
  });

  it('divides by 1.5 at 150%', () => {
    expect(cssPixelsFromVisual(30, 150, 100)).toBe(20);
    expect(cssPixelsFromVisual(-15, 300, 200)).toBe(-10);
  });

  it('returns the input when css height is 0 or NaN', () => {
    expect(cssPixelsFromVisual(40, 100, 0)).toBe(40);
    expect(cssPixelsFromVisual(-8, 100, 0)).toBe(-8);
    expect(cssPixelsFromVisual(40, 100, Number.NaN)).toBe(40);
  });

  it('returns the input when the scale is not a positive finite number', () => {
    expect(cssPixelsFromVisual(40, 0, 200)).toBe(40);
    expect(cssPixelsFromVisual(40, -10, 200)).toBe(40);
    expect(cssPixelsFromVisual(40, Number.NaN, 200)).toBe(40);
    expect(cssPixelsFromVisual(40, Infinity, 200)).toBe(40);
    expect(cssPixelsFromVisual(40, 100, -5)).toBe(40);
    expect(cssPixelsFromVisual(40, 100, Infinity)).toBe(40);
  });
});

describe('visiblePaneCenter', () => {
  it('uses the box center when the pane sits fully in the viewport', () => {
    expect(visiblePaneCenter({ top: 20, height: 200, bottom: 220 }, 800)).toBe(120);
  });

  it('uses the visible middle when a sticky 100vh pane is 1.5× the viewport', () => {
    // 150% zoom: height 100vh paints 918px in a 612px viewport. Box center is 459, 153px below the visible center.
    const pane = { top: 0, height: 918, bottom: 918 };
    expect(visiblePaneCenter(pane, 612)).toBe(306);
    expect(pane.top + pane.height / 2 - visiblePaneCenter(pane, 612)).toBe(153);
  });

  it('clips a pane that starts below a header and runs past the viewport', () => {
    expect(visiblePaneCenter({ top: 48, height: 1200, bottom: 1248 }, 800)).toBe(424);
  });

  it('clips the top when the pane starts above the viewport', () => {
    expect(visiblePaneCenter({ top: -100, height: 400, bottom: 300 }, 800)).toBe(150);
  });

  it('uses the viewport middle when the pane overhangs both edges', () => {
    expect(visiblePaneCenter({ top: -40, height: 1000, bottom: 960 }, 800)).toBe(400);
  });

  it('keeps a 4px slice on the visible center', () => {
    expect(visiblePaneCenter({ top: -20, height: 24, bottom: 4 }, 800)).toBe(2);
  });

  it('falls back to the box center when the visible slice is under 4px', () => {
    expect(visiblePaneCenter({ top: -20, height: 23, bottom: 3 }, 500)).toBe(-8.5);
    expect(visiblePaneCenter({ top: 900, height: 200, bottom: 1100 }, 800)).toBe(1000);
  });
});

describe('contentsLineHold', () => {
  it('keeps the unclamped line when it lies in the visible contents', () => {
    expect(contentsLineHold(240, 80, 560)).toBe(240);
    expect(contentsLineHold(80, 80, 560)).toBe(80);
    expect(contentsLineHold(560, 80, 560)).toBe(560);
  });

  it('returns null when the line is missing or outside, so the link anchor is used', () => {
    expect(contentsLineHold(40, 80, 560)).toBeNull();
    expect(contentsLineHold(600, 80, 560)).toBeNull();
    expect(contentsLineHold(null, 80, 560)).toBeNull();
    expect(contentsLineHold(Number.NaN, 80, 560)).toBeNull();
    expect(contentsLineHold(180, 400, 100)).toBeNull();
    expect(contentsLineHold(40, Number.NaN, 300)).toBeNull();
  });
});

describe('contentsHoldY', () => {
  it('keeps the blue line when it is inside the visible contents', () => {
    expect(contentsHoldY(240, 80, 560, 320)).toBe(240);
    expect(contentsHoldY(80, 80, 560, 320)).toBe(80);
    expect(contentsHoldY(560, 80, 560, 320)).toBe(560);
  });

  it('uses the visible centre when the line is outside or missing', () => {
    expect(contentsHoldY(40, 80, 560, 320)).toBe(320);
    expect(contentsHoldY(600, 80, 560, 320)).toBe(320);
    expect(contentsHoldY(null, 80, 560, 320)).toBe(320);
    expect(contentsHoldY(Number.NaN, 80, 560, 320)).toBe(320);
  });
});

describe('contentsLinkError', () => {
  it('is how far the link drifted from the held offset', () => {
    expect(contentsLinkError(310, 300, 10)).toBe(0);
    expect(contentsLinkError(340, 300, 10)).toBe(30);
    expect(contentsLinkError(Number.NaN, 300, 10)).toBe(0);
  });
});

describe('clampContentsTarget', () => {
  it('keeps a target inside the visible contents and clamps one that zoom pushed outside', () => {
    expect(clampContentsTarget(240, 80, 560)).toBe(240);
    expect(clampContentsTarget(80, 80, 560)).toBe(80);
    expect(clampContentsTarget(560, 80, 560)).toBe(560);
    // 50% CSS zoom: a sticky 100vh pane is only half the viewport, so the old screen Y sits below it.
    expect(clampContentsTarget(500, 0, 300)).toBe(300);
    expect(clampContentsTarget(-20, 0, 300)).toBe(0);
  });

  it('leaves the target alone when the span cannot be used', () => {
    expect(clampContentsTarget(180, 400, 100)).toBe(180);
    expect(clampContentsTarget(Number.NaN, 0, 300)).toBeNaN();
    expect(clampContentsTarget(40, Number.NaN, 300)).toBe(40);
  });
});

function box(top: number, height: number, left: number, width: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left,
    right: left + width,
    width,
    x: left,
    y: top,
    toJSON() {
      return {};
    },
  } as DOMRect;
}

function stubScroll(el: HTMLElement, clientHeight: number, scrollHeight: number) {
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: clientHeight });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  el.scrollTop = 0;
}

describe('sync() contents scroller', () => {
  it('skips a non-scrollable nav and centers the blue bar in the scrollable aside', () => {
    const previousWidth = window.innerWidth;
    const previousHeight = window.innerHeight;
    window.innerWidth = 1200;
    window.innerHeight = 800;

    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    const cancel = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const aside = document.createElement('aside');
    const nav = document.createElement('nav');
    const main = document.createElement('main');
    aside.style.overflowY = 'auto';
    nav.style.overflowY = 'visible';
    aside.append(nav);
    document.body.append(aside, main);

    const linkTops = [40, 80, 120, 900];
    const contentTops = [0, 100, 200, 300];
    const linkHeight = 20;
    for (let i = 0; i < 4; i++) {
      const id = `s${i + 1}`;
      const link = document.createElement('a');
      link.href = `#${id}`;
      link.textContent = id;
      const top = linkTops[i];
      link.getBoundingClientRect = () => box(top, linkHeight, 16, 160);
      nav.append(link);

      const heading = document.createElement('h2');
      heading.id = id;
      heading.textContent = id;
      const contentTop = contentTops[i];
      heading.getBoundingClientRect = () => box(contentTop, 24, 400, 500);
      main.append(heading);
    }

    const side = () => box(0, 800, 0, 220);
    nav.getBoundingClientRect = side;
    aside.getBoundingClientRect = side;
    // Taller than the client box, but overflow-y:visible so it must not scroll.
    stubScroll(nav, 800, 2400);
    stubScroll(aside, 800, 2400);

    let sync: (() => void) | null = null;
    const index = attachSideIndex(document, window.location.href, (fn) => {
      sync = fn;
    });
    try {
      expect(getComputedStyle(nav).overflowY).toBe('visible');
      expect(getComputedStyle(aside).overflowY).toBe('auto');
      expect(nav.scrollHeight).toBeGreaterThan(nav.clientHeight + 16);

      frames.shift()?.(0);
      expect(sync).toEqual(expect.any(Function));

      // Every section is above the viewport middle, so the bar sits on the last link.
      const lineY = linkTops[3] + linkHeight / 2;
      const pane = aside.getBoundingClientRect();
      const viewH = window.innerHeight;
      const delta = lineY - visiblePaneCenter(pane, viewH);
      const expected =
        aside.scrollTop + cssPixelsFromVisual(delta, pane.height, aside.offsetHeight);

      sync!();

      expect(nav.scrollTop).toBe(0);
      expect(aside.scrollTop).toBe(expected);
      expect(aside.scrollTop).toBe(510);
    } finally {
      index.destroy();
      document.body.replaceChildren();
      window.innerWidth = previousWidth;
      window.innerHeight = previousHeight;
      raf.mockRestore();
      cancel.mockRestore();
    }
  });
});
