// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  binFractions,
  documentMarkFraction,
  filterBodyMarks,
  fractionToTrackY,
  htmlMarkFraction,
  isInsideTableOfContents,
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

const MARK_SCROLL_HEIGHT = 2000;

function markFraction(mark: HTMLElement): number {
  const rectTop = Number(mark.dataset.top);
  const rectHeight = Number(mark.dataset.h ?? 20);
  return htmlMarkFraction({
    rectTop,
    rectHeight,
    containerTop: 0,
    scrollTop: 0,
    scrollHeight: MARK_SCROLL_HEIGHT,
    zoom: 1,
  });
}

/** Orange `list` marks and blue `page` marks, as the two scrollbar layers. */
function layerMarks(html: string): { list: HTMLElement[]; page: HTMLElement[] } {
  document.body.innerHTML = html;
  const all = [...document.querySelectorAll('mark')] as HTMLElement[];
  return {
    list: all.filter((mark) => mark.dataset.layer === 'list'),
    page: all.filter((mark) => mark.dataset.layer === 'page'),
  };
}

function texts(marks: readonly HTMLElement[]): string[] {
  return marks.map((mark) => (mark.textContent || '').trim());
}

/**
 * TOC ticks drop out of both layers. Body ticks keep the fraction `htmlMarkFraction`
 * would plot for that mark, so removing the TOC does not move the body ticks.
 */
function expectBodyTicks(html: string, listTexts: string[], pageTexts: string[]): void {
  const { list, page } = layerMarks(html);
  const listBody = filterBodyMarks(list);
  const pageBody = filterBodyMarks(page);
  expect(texts(listBody)).toEqual(listTexts);
  expect(texts(pageBody)).toEqual(pageTexts);
  for (const mark of [...listBody, ...pageBody]) {
    expect(isInsideTableOfContents(mark)).toBe(false);
    const rectTop = Number(mark.dataset.top);
    const rectHeight = Number(mark.dataset.h ?? 20);
    expect(markFraction(mark)).toBeCloseTo((rectTop + rectHeight / 2) / MARK_SCROLL_HEIGHT, 5);
  }
  const kept = new Set<HTMLElement>([...listBody, ...pageBody]);
  for (const mark of [...list, ...page]) {
    expect(isInsideTableOfContents(mark)).toBe(!kept.has(mark));
  }
}

describe('table of contents scrollbar exclusion', () => {
  it('drops nav[role=doc-toc] hits and keeps body fractions on both layers', () => {
    expectBodyTicks(
      `
      <nav role="doc-toc">
        <a href="#ch"><mark data-layer="list" data-top="40">toc-list</mark></a>
        <mark data-layer="page" data-top="48">toc-page</mark>
      </nav>
      <p id="ch">
        <mark data-layer="list" data-top="800">body-list</mark>
        <mark data-layer="page" data-top="880" data-h="40">body-page</mark>
      </p>
      `,
      ['body-list'],
      ['body-page'],
    );
  });

  it('drops #TOC, .toc, aria-label, and .toctree-wrapper hits', () => {
    expectBodyTicks(
      `
      <nav id="TOC"><mark data-layer="list" data-top="10">pandoc</mark></nav>
      <div class="toc"><mark data-layer="page" data-top="20">classic</mark></div>
      <div aria-label="Table of Contents"><mark data-layer="list" data-top="30">labelled</mark></div>
      <div class="toctree-wrapper compound"><mark data-layer="page" data-top="40">sphinx</mark></div>
      <div class="sphinxsidebar"><mark data-layer="list" data-top="42">sidebar</mark></div>
      <nav class="md-nav md-nav--secondary" data-md-component="toc"><mark data-layer="page" data-top="44">mkdocs</mark></nav>
      <nav aria-labelledby="toc-label"><h2 id="toc-label">Table of Contents</h2><mark data-layer="list" data-top="46">by-id</mark></nav>
      <article>
        <mark data-layer="list" data-top="600" data-h="20">body-list</mark>
        <mark data-layer="page" data-top="700" data-h="20">body-page</mark>
      </article>
      `,
      ['body-list'],
      ['body-page'],
    );
  });

  it('drops a Table of Contents heading paired with a list of #anchor links', () => {
    expectBodyTicks(
      `
      <h2>Table of <mark data-layer="page" data-top="20">Contents</mark></h2>
      <ul>
        <li><a href="#intro"><mark data-layer="list" data-top="60">toc-list</mark></a></li>
        <li><a href="#next"><mark data-layer="list" data-top="80">toc-page</mark></a></li>
      </ul>
      <section id="intro">
        <h2>Introduction</h2>
        <p>
          <mark data-layer="list" data-top="900">body-list</mark>
          <mark data-layer="page" data-top="960" data-h="16">body-page</mark>
        </p>
      </section>
      `,
      ['body-list'],
      ['body-page'],
    );
  });

  it('drops the same heading+list when it is the only content of a wrapper', () => {
    expectBodyTicks(
      `
      <section>
        <div class="toc-title">Contents</div>
        <ol>
          <li><a href="#a"><mark data-layer="list" data-top="100">toc-list</mark></a></li>
        </ol>
      </section>
      <p><mark data-layer="list" data-top="1100">body-list</mark></p>
      <p><mark data-layer="page" data-top="1200">body-page</mark></p>
      `,
      ['body-list'],
      ['body-page'],
    );
  });

  it('keeps a normal section, main, and article and only drops their TOC child', () => {
    expectBodyTicks(
      `
      <section>
        <h2>Table of Contents</h2>
        <ul>
          <li><a href="#intro"><mark data-layer="list" data-top="50">sec-toc-list</mark></a></li>
        </ul>
        <h2 id="intro">Introduction</h2>
        <p><mark data-layer="list" data-top="500">sec-body-list</mark></p>
        <p><mark data-layer="page" data-top="540">sec-body-page</mark></p>
      </section>
      <main>
        <nav class="toc"><mark data-layer="list" data-top="70">main-toc</mark></nav>
        <p><mark data-layer="page" data-top="1500">main-body</mark></p>
      </main>
      <article>
        <div id="table-of-contents"><mark data-layer="page" data-top="90">article-toc</mark></div>
        <p><mark data-layer="list" data-top="1600">article-body</mark></p>
      </article>
      `,
      ['sec-body-list', 'article-body'],
      ['sec-body-page', 'main-body'],
    );
  });

  it('keeps body marks in a page wrapper that has a TOC child and a main', () => {
    expectBodyTicks(
      `
      <div class="page has-toc">
        <nav class="toc">
          <mark data-layer="list" data-top="30">page-toc-list</mark>
          <mark data-layer="page" data-top="36">page-toc-page</mark>
        </nav>
        <main>
          <p>
            <mark data-layer="list" data-top="800">body-list</mark>
            <mark data-layer="page" data-top="880" data-h="40">body-page</mark>
          </p>
        </main>
      </div>
      `,
      ['body-list'],
      ['body-page'],
    );
  });

  it('keeps body marks inside main.with-toc', () => {
    expectBodyTicks(
      `
      <main class="with-toc">
        <p>
          <mark data-layer="list" data-top="640">body-list</mark>
          <mark data-layer="page" data-top="720">body-page</mark>
        </p>
      </main>
      `,
      ['body-list'],
      ['body-page'],
    );
  });

  it('treats only an exact contents label or a table-of-contents phrase as a TOC name', () => {
    expectBodyTicks(
      `
      <main aria-label="Main contents">
        <mark data-layer="list" data-top="500">main-list</mark>
        <mark data-layer="page" data-top="540">main-page</mark>
      </main>
      <div aria-label="Page contents">
        <mark data-layer="list" data-top="600">page-list</mark>
        <mark data-layer="page" data-top="640">page-page</mark>
      </div>
      <nav aria-label="Contents">
        <mark data-layer="list" data-top="20">exact-contents</mark>
      </nav>
      <nav aria-label="Table of Contents">
        <mark data-layer="page" data-top="28">phrase-toc</mark>
      </nav>
      `,
      ['main-list', 'page-list'],
      ['main-page', 'page-page'],
    );
  });

  it('does not treat page-layout toc flags as a table of contents', () => {
    expectBodyTicks(
      `
      <div class="has-toc">
        <p><mark data-layer="list" data-top="200">has-list</mark></p>
      </div>
      <div class="show_toc">
        <p><mark data-layer="page" data-top="240">show-page</mark></p>
      </div>
      <section id="tocOpen" class="toc-hidden withoutToc">
        <p><mark data-layer="list" data-top="280">camel-list</mark></p>
        <p><mark data-layer="page" data-top="320">camel-page</mark></p>
      </section>
      <div class="no-toc hide-toc toc-closed toc-disabled toc-visible">
        <p><mark data-layer="list" data-top="360">flags-list</mark></p>
      </div>
      <nav class="toc">
        <mark data-layer="page" data-top="40">still-toc</mark>
      </nav>
      `,
      ['has-list', 'camel-list', 'flags-list'],
      ['show-page', 'camel-page'],
    );
  });

  it('does not treat stock, protocol, or main content as a table of contents', () => {
    expectBodyTicks(
      `
      <div class="stock"><mark data-layer="list" data-top="200">stock</mark></div>
      <div id="protocol" class="protocol"><mark data-layer="page" data-top="240">protocol</mark></div>
      <section aria-label="main content"><mark data-layer="list" data-top="280">content</mark></section>
      <p aria-label="content"><mark data-layer="page" data-top="320">singular</mark></p>
      <div class="autocomplete"><mark data-layer="list" data-top="360">autocomplete</mark></div>
      <h2>Contents of the archive</h2>
      <ul>
        <li><a href="#x"><mark data-layer="page" data-top="400">not-a-toc-list</mark></a></li>
      </ul>
      `,
      ['stock', 'content', 'autocomplete'],
      ['protocol', 'singular', 'not-a-toc-list'],
    );
  });

  it('skips a leading TOC mark so the scroll container follows a main-body mark', () => {
    const { list, page } = layerMarks(`
      <nav class="toc" id="toc">
        <mark data-layer="list" data-top="8">sidebar</mark>
        <mark data-layer="page" data-top="16">sidebar-page</mark>
      </nav>
      <article>
        <mark data-layer="page" data-top="640">body-page</mark>
      </article>
    `);
    // Same order App uses: orange list layer, then blue page layer.
    let chosen: HTMLElement | null = null;
    for (const mark of list) {
      if (mark.isConnected && !isInsideTableOfContents(mark)) {
        chosen = mark;
        break;
      }
    }
    if (!chosen) {
      for (const mark of page) {
        if (mark.isConnected && !isInsideTableOfContents(mark)) {
          chosen = mark;
          break;
        }
      }
    }
    expect(chosen?.textContent).toBe('body-page');
    expect(filterBodyMarks(list)).toEqual([]);
    expect(texts(filterBodyMarks(page))).toEqual(['body-page']);
  });
});
