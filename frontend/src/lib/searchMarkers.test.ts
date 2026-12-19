import { describe, expect, it } from 'vitest';
import {
  binFractions,
  documentMarkFraction,
  fractionToTrackY,
  htmlMarkFraction,
  markerLanes,
  markerTrackBox,
  matchCharOffset,
  pdfMatchYFraction,
  zoomedScrollbarSize,
  type ScrollbarMetrics,
} from './searchMarkers';

describe('documentMarkFraction', () => {
  it('uses the taller of the document and body scroll heights', () => {
    expect(documentMarkFraction(100, 50, 400, 200)).toBe(150 / 400);
    expect(documentMarkFraction(0, 0, 0, 0)).toBe(0);
    expect(documentMarkFraction(500, 500, 100, 100)).toBe(1);
  });
});

describe('binFractions', () => {
  it('dedupes hits that share a 2px row and stays within the track', () => {
    const fractions = [0, 0.004, 0.009, 0.5, 0.5, 1, Number.NaN];
    const binned = binFractions(fractions, 100, 2);
    expect(binned.length).toBeLessThanOrEqual(Math.ceil(100 / 2));
    expect(binned.length).toBe(3);
    expect(binned[0]).toBeCloseTo(0.01, 5);
    expect(binned[1]).toBeCloseTo(0.51, 5);
    expect(binned[2]).toBeCloseTo(0.99, 5);
  });

  it('collapses thousands of hits to one tick per bucket', () => {
    const fractions = Array.from({ length: 5000 }, (_, i) => i / 4999);
    const binned = binFractions(fractions, 200, 2);
    expect(binned.length).toBeLessThanOrEqual(100);
    expect(binned.length).toBeGreaterThan(50);
  });
});

function scrollingMetrics(patch: Partial<ScrollbarMetrics> = {}): ScrollbarMetrics {
  return {
    scrollHeight: 2000,
    clientHeight: 400,
    scrollbarWidth: 17,
    horizontalScrollbarHeight: 17,
    hasVerticalScrollbar: true,
    ...patch,
  };
}

describe('markerTrackBox', () => {
  it('insets a classic scrollbar by the up arrow and the down arrow plus horizontal corner', () => {
    const box = markerTrackBox(scrollingMetrics({ scrollbarWidth: 15, horizontalScrollbarHeight: 12 }));
    expect(box.visible).toBe(true);
    expect(box.right).toBe(0);
    expect(box.width).toBe(15);
    expect(box.top).toBe(15);
    expect(box.bottom).toBe(15 + 12);
  });

  it('uses a 12px overlay lane flush with the scrollport when the scrollbar takes no width', () => {
    expect(
      markerTrackBox(scrollingMetrics({ scrollbarWidth: 0, horizontalScrollbarHeight: 0 })),
    ).toEqual({ visible: true, right: 0, width: 12, top: 0, bottom: 0 });
  });

  it('hides the track when the document does not scroll', () => {
    expect(
      markerTrackBox(
        scrollingMetrics({
          scrollHeight: 400,
          clientHeight: 400,
          hasVerticalScrollbar: false,
        }),
      ).visible,
    ).toBe(false);
    expect(
      markerTrackBox(
        scrollingMetrics({
          scrollHeight: 401,
          clientHeight: 400,
          hasVerticalScrollbar: true,
        }),
      ).visible,
    ).toBe(false);
  });
});

describe('fractionToTrackY', () => {
  it('maps a short document linearly when the thumb is taller than the minimum', () => {
    // rawThumb = 200 * (200 / 400) = 100 >= 32, so the thumb is unclamped.
    const track = 200;
    const scrollHeight = 400;
    const clientHeight = 200;
    const minThumb = 32;
    expect(fractionToTrackY(0, track, scrollHeight, clientHeight, minThumb)).toBe(0);
    expect(fractionToTrackY(0.25, track, scrollHeight, clientHeight, minThumb)).toBe(50);
    expect(fractionToTrackY(1, track, scrollHeight, clientHeight, minThumb)).toBe(200);
    expect(fractionToTrackY(0.5, track, scrollHeight, clientHeight, 0)).toBe(100);
  });

  it('maps a long document through the clamped thumb centre', () => {
    // rawThumb = 200 * (200 / 5000) = 8 < 32. maxScroll = 4800. travel = 168.
    const track = 200;
    const scrollHeight = 5000;
    const clientHeight = 200;
    const minThumb = 32;
    expect(fractionToTrackY(0, track, scrollHeight, clientHeight, minThumb)).toBe(16);
    expect(fractionToTrackY(0.5, track, scrollHeight, clientHeight, minThumb)).toBe(100);
    expect(fractionToTrackY(1, track, scrollHeight, clientHeight, minThumb)).toBe(184);
    // Overlay scrollbars are not clamped, even on a long document.
    expect(fractionToTrackY(0, track, scrollHeight, clientHeight, 0)).toBe(0);
    expect(fractionToTrackY(1, track, scrollHeight, clientHeight, 0)).toBe(200);
  });

  it('returns 0 when the track or the scrollport has no length', () => {
    expect(fractionToTrackY(0.4, 0, 1000, 100, 32)).toBe(0);
    expect(fractionToTrackY(0.4, 100, 0, 100, 32)).toBe(0);
    expect(fractionToTrackY(0.4, 100, 1000, 0, 32)).toBe(0);
    // A non-finite fraction is the top of the document, which a clamped thumb centres.
    expect(fractionToTrackY(Number.NaN, 100, 1000, 100, 32)).toBe(16);
  });

  it('bins clamped hits by thumb position so the top plateau is one tick', () => {
    const geometry = { scrollHeight: 5000, clientHeight: 200, minThumbPx: 32 };
    const binned = binFractions([0, 0.001, 0.5, 1], 200, 2, geometry);
    expect(binned.length).toBe(3);
    expect(fractionToTrackY(binned[0], 200, 5000, 200, 32)).toBeCloseTo(17, 5);
    expect(fractionToTrackY(binned[1], 200, 5000, 200, 32)).toBeCloseTo(101, 5);
    // The bottom thumb centre is trackHeight - minThumb/2 = 184, one pixel inside that bucket.
    expect(fractionToTrackY(binned[2], 200, 5000, 200, 32)).toBeCloseTo(184, 5);
  });
});

describe('htmlMarkFraction', () => {
  it('converts the visual midpoint by zoom 0.75, 1, and 1.5 before adding scrollTop', () => {
    // Visual box 100..140, midpoint 120. Scroller top is 40, so the visual delta is 80.
    const input = {
      rectTop: 100,
      rectHeight: 40,
      containerTop: 40,
      scrollTop: 200,
      scrollHeight: 2000,
    };
    expect(htmlMarkFraction({ ...input, zoom: 1 })).toBeCloseTo((200 + 80) / 2000, 5);
    expect(htmlMarkFraction({ ...input, zoom: 0.75 })).toBeCloseTo((200 + 80 / 0.75) / 2000, 5);
    expect(htmlMarkFraction({ ...input, zoom: 1.5 })).toBeCloseTo((200 + 80 / 1.5) / 2000, 5);
  });
});

describe('zoomedScrollbarSize', () => {
  const bar = 17;
  const zooms = [0.7, 1, 1.5];

  it('keeps a standards-mode window scrollbar exact at zoom 0.7, 1, and 1.5', () => {
    const frameW = 1000;
    const frameH = 640;
    for (const zoom of zooms) {
      for (const thickness of [bar, 0]) {
        // CSS1Compat: documentElement client* stays in unzoomed viewport px.
        const size = zoomedScrollbarSize({
          kind: 'window',
          zoom,
          compatMode: 'CSS1Compat',
          frameClientWidth: frameW,
          frameClientHeight: frameH,
          docClientWidth: frameW - thickness,
          docClientHeight: frameH - thickness,
        });
        expect({ zoom, thickness, ...size }).toEqual({
          zoom,
          thickness,
          scrollbarWidth: thickness,
          horizontalScrollbarHeight: thickness,
        });
      }
    }
  });

  it('keeps a quirks-mode window scrollbar exact at zoom 0.7, 1, and 1.5', () => {
    const frameW = 1000;
    const frameH = 640;
    for (const zoom of zooms) {
      for (const thickness of [bar, 0]) {
        // BackCompat: documentElement client* is (outer - scrollbar) / zoom.
        const size = zoomedScrollbarSize({
          kind: 'window',
          zoom,
          compatMode: 'BackCompat',
          frameClientWidth: frameW,
          frameClientHeight: frameH,
          docClientWidth: (frameW - thickness) / zoom,
          docClientHeight: (frameH - thickness) / zoom,
        });
        expect({ zoom, thickness, ...size }).toEqual({
          zoom,
          thickness,
          scrollbarWidth: thickness,
          horizontalScrollbarHeight: thickness,
        });
      }
    }
  });

  it('keeps an inner overflow scrollbar at 17px for zoom 0.7, 1, and 1.5', () => {
    const outerW = 1000;
    const outerH = 640;
    for (const zoom of zooms) {
      // offset* and client* are both inner CSS px: (outer visual size) / zoom.
      const size = zoomedScrollbarSize({
        kind: 'inner',
        zoom,
        offsetWidth: outerW / zoom,
        offsetHeight: outerH / zoom,
        clientWidth: (outerW - bar) / zoom,
        clientHeight: (outerH - bar) / zoom,
      });
      expect({ zoom, ...size }).toEqual({
        zoom,
        scrollbarWidth: bar,
        horizontalScrollbarHeight: bar,
      });
    }
  });

  it('treats a non-finite or non-positive zoom as 1', () => {
    const frameW = 1000;
    const frameH = 640;
    for (const zoom of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      for (const compatMode of ['CSS1Compat', 'BackCompat']) {
        const size = zoomedScrollbarSize({
          kind: 'window',
          zoom,
          compatMode,
          frameClientWidth: frameW,
          frameClientHeight: frameH,
          docClientWidth: frameW - bar,
          docClientHeight: frameH - bar,
        });
        expect({ compatMode, ...size }).toEqual({
          compatMode,
          scrollbarWidth: bar,
          horizontalScrollbarHeight: bar,
        });
      }
    }
  });
});

describe('markerLanes', () => {
  it('splits the track when both layers have hits and uses the full width otherwise', () => {
    expect(markerLanes(true, true)).toEqual({
      list: { x: 0, width: 0.5 },
      page: { x: 0.5, width: 0.5 },
    });
    expect(markerLanes(true, false)).toEqual({ list: { x: 0, width: 1 }, page: null });
    expect(markerLanes(false, true)).toEqual({ list: null, page: { x: 0, width: 1 } });
    expect(markerLanes(false, false)).toEqual({ list: null, page: null });
  });
});

describe('pdf match fractions', () => {
  it('reads a character offset from a number or a match object', () => {
    expect(matchCharOffset(12)).toBe(12);
    expect(matchCharOffset({ index: 4, length: 3 })).toBe(4);
    expect(matchCharOffset(-2)).toBe(0);
    expect(matchCharOffset(null)).toBe(0);
  });

  it('places a measured match by page box and character offset', () => {
    expect(
      pdfMatchYFraction({
        pageTop: 100,
        pageHeight: 200,
        charOffset: 50,
        textLength: 100,
        scrollHeight: 1000,
        pageIdx: 0,
        numPages: 4,
      }),
    ).toBeCloseTo(0.2, 5);
  });

  it('uses the middle of a measured page when the page has no text', () => {
    expect(
      pdfMatchYFraction({
        pageTop: 100,
        pageHeight: 200,
        charOffset: 10,
        textLength: 0,
        scrollHeight: 1000,
        pageIdx: 0,
        numPages: 4,
      }),
    ).toBeCloseTo(0.2, 5);
  });

  it('falls back to the middle of the page when the page is not measured', () => {
    expect(
      pdfMatchYFraction({
        pageTop: null,
        pageHeight: null,
        charOffset: 10,
        textLength: 40,
        scrollHeight: 0,
        pageIdx: 1,
        numPages: 4,
      }),
    ).toBeCloseTo(1.5 / 4, 5);
  });
});
