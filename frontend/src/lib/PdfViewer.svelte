<script lang="ts">
  import { onMount } from 'svelte';
  import CopyPopup from './CopyPopup.svelte';
  import { copyImageToClipboard, copyToClipboard, selectedTextIn, wordAtPoint } from './wordAtPoint';
  import type { EventBus, PDFFindController, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
  import type { PDFDocumentProxy } from 'pdfjs-dist';
  import { pdfFindSettled, pdfMatchTarget, pdfPageMatchesReady, pdfReportedCounts, type PdfFindProgress } from './pdfMatch';
  import { matchCharOffset, pdfMatchYFraction, scrollbarMetrics, type ScrollbarMetrics } from './searchMarkers';
  import { indexMarkY } from './sideIndex';
  import { buildToc, destTop, topFraction, readingKeyFromPages, type OutlineNode, type TocRow } from './pdfOutline';
import { activeTocId, scrollIntoContainer } from './tocSync';
  import {
    correctScrollByVisual,
    pageFraction,
    pageFractionVisualDelta,
    paneCentre,
    pdfCentreOrigin,
    ZOOM_ANCHOR_ITERS,
    zoomAnchorSettled,
  } from './docZoom';

  const TEXT_LAYER = 1;
  const ANNOTATIONS = 1;
  const NO_EDITOR = -1;

  export type PdfFindFlags = { regex: boolean; matchCase: boolean; wholeWord: boolean };
  export type PdfFindLayer = 'list' | 'page';
  /** 1-based page and the 0-based index of the hit on that page. */
  export type PdfMatchJump = { page: number; pageIndex: number };
  /** Which scroll just finished: a find pass, showPage, or a chosen hit. */
  export type PdfSearchLand = 'find' | 'page' | 'match';
  export type PdfFindApi = {
    search(layer: PdfFindLayer, query: string, flags: PdfFindFlags, jump?: PdfMatchJump | null): void;
    again(layer: PdfFindLayer, previous: boolean): void;
    clear(layer: PdfFindLayer): void;
    showPage(page: number): void;
    /** Make the match at `pageIndex` on 1-based `page` the current highlight. */
    goToMatch(layer: PdfFindLayer, page: number, pageIndex: number): void;
  };

  let {
    src,
    overlay = false,
    scale = 1,
    onScale,
    onZoomWheel,
    reusePdfZoom,
    commitPdfZoom,
    onReady,
    onSettled,
    onPageProgress,
    onApi,
    onPdfFind,
    onMatchFractions,
    onBookmark,
    onSearchLanded,
    onOutlineReady,
    onContentsSync,
  }: {
    src: string;
    overlay?: boolean;
    /** Shared document zoom. 1 is actual size. */
    scale?: number;
    onScale?: (scale: number) => void;
    onZoomWheel?: (event: WheelEvent) => void;
    /** Page and fractions from the current zoom session, or null to capture. */
    reusePdfZoom?: (scrollTop: number, scrollLeft: number) => PdfZoomAnchor | null;
    /** Scroll positions after the correction. Null anchor clears the session. */
    commitPdfZoom?: (anchor: PdfZoomAnchor | null, scrollTop: number, scrollLeft: number) => void;
    onReady?: (root: HTMLElement) => void;
    onSettled?: (src: string) => void;
    onPageProgress?: (loaded: number, total: number, src: string) => void;
    onApi?: (api: PdfFindApi) => void;
    onPdfFind?: (info: { layer: PdfFindLayer; current: number; total: number; pending: boolean }) => void;
    /** Normalized Y fractions (0..1) and the scroller's scrollbar metrics for one find layer. */
    onMatchFractions?: (info: {
      layer: PdfFindLayer;
      fractions: number[];
      metrics: ScrollbarMetrics;
    }) => void;
    /** Adds “Bookmark this” to the right-click menu. */
    onBookmark?: () => void;
    /**
     * A find pass, showPage, or selected-hit scroll has been applied.
     * Fired on a microtask so the caller can arm the listener first.
     */
    onSearchLanded?: (kind: PdfSearchLand) => void;
    /** Outline rows were replaced and, when present, painted. */
    onOutlineReady?: () => void;
    /** Scroll the outline to the reading position. False when the pages are not measurable yet. */
    onContentsSync?: (sync: (() => boolean) | null) => void;
  } = $props();

  let frame = $state<HTMLDivElement | null>(null);
  let scroller = $state<HTMLDivElement | null>(null);
  let host = $state<HTMLDivElement | null>(null);
  let tocEl = $state<HTMLElement | null>(null);
  let tocBody = $state<HTMLElement | null>(null);
  let toc = $state<TocRow[]>([]);
  let lineTop = $state(0);
  let showTocLine = $state(false);
  let tocWidth = $state(readTocWidth());
  let tocDragging = $state(false);
  let error = $state<string | null>(null);
  let loading = $state(true);
  let viewerReady = $state(false);
  let findLayer = $state<PdfFindLayer | null>(null);
  let copyMenu = $state<{
    x: number;
    y: number;
    text: string;
    image: HTMLImageElement | null;
    canvas: HTMLCanvasElement | null;
  } | null>(null);

  let loadUrl: (url: string) => Promise<void> = async () => {};
  let gotoDest: ((dest: string | unknown[]) => void) | null = null;
  let pdfViewerRef: PDFViewer | null = null;
  /** True only after pagesinit, so a load does not scale the previous document. */
  let pdfScaleLive = $state(false);
  /** Set while pagesinit applies the scale, so the effect does not apply it twice. */
  let suspendScaleEffect = false;
  let reportAlive = true;
  /** Latest prop values. pagesinit runs inside onMount and must not close over the first scale. */
  let latestScale = 1;

  export type PdfZoomAnchor = {
    page: HTMLElement;
    pageNumber: number;
    fracX: number;
    fracY: number;
    targetX: number;
    targetY: number;
  };

  function pageNumberOf(page: HTMLElement): number {
    const n = Number(page.dataset.pageNumber);
    return Number.isInteger(n) && n > 0 ? n : 0;
  }

  function resolvePdfPage(container: HTMLElement, hold: PdfZoomAnchor): HTMLElement | null {
    if (hold.page.isConnected && container.contains(hold.page)) return hold.page;
    if (!hold.pageNumber) return null;
    const node = container.querySelector(`.page[data-page-number="${hold.pageNumber}"]`);
    return node instanceof HTMLElement ? node : null;
  }

  function pdfVisibleCentre(container: HTMLElement): { x: number; y: number } {
    const box = container.getBoundingClientRect();
    const mid = paneCentre(container.clientWidth, container.clientHeight);
    return {
      x: box.left + container.clientLeft + mid.x,
      y: box.top + container.clientTop + mid.y,
    };
  }

  function pageUnderCentre(container: HTMLElement, centre: { x: number; y: number }): HTMLElement | null {
    const doc = container.ownerDocument;
    const hit = doc.elementFromPoint(centre.x, centre.y);
    const fromHit = hit?.closest('.page');
    if (fromHit instanceof HTMLElement && container.contains(fromHit)) return fromHit;
    let best: HTMLElement | null = null;
    let bestDist = Infinity;
    for (const node of container.querySelectorAll('.page')) {
      if (!(node instanceof HTMLElement)) continue;
      const rect = node.getBoundingClientRect();
      if (centre.x >= rect.left && centre.x <= rect.right && centre.y >= rect.top && centre.y <= rect.bottom) {
        return node;
      }
      const dist = Math.abs(centre.y - (rect.top + rect.height / 2));
      if (dist < bestDist) {
        bestDist = dist;
        best = node;
      }
    }
    return best;
  }

  function capturePdfHold(container: HTMLElement): PdfZoomAnchor | null {
    const centre = pdfVisibleCentre(container);
    const page = pageUnderCentre(container, centre);
    if (!page) return null;
    const rect = page.getBoundingClientRect();
    return {
      page,
      pageNumber: pageNumberOf(page),
      fracX: pageFraction(centre.x, rect.left, rect.width),
      fracY: pageFraction(centre.y, rect.top, rect.height),
      targetX: centre.x,
      targetY: centre.y,
    };
  }

  function settlePdfHold(container: HTMLElement, hold: PdfZoomAnchor | null): PdfZoomAnchor | null {
    if (!hold) return null;
    const page = resolvePdfPage(container, hold);
    if (!page) return null;
    const live = page === hold.page ? hold : { ...hold, page };
    for (let i = 0; i < ZOOM_ANCHOR_ITERS; i++) {
      const rect = page.getBoundingClientRect();
      const errorX = pageFractionVisualDelta(live.fracX, rect.left, rect.width, live.targetX);
      const errorY = pageFractionVisualDelta(live.fracY, rect.top, rect.height, live.targetY);
      if (zoomAnchorSettled(errorX) && zoomAnchorSettled(errorY)) return live;
      let moved = false;
      if (!zoomAnchorSettled(errorY)) {
        moved =
          correctScrollByVisual(
            errorY,
            () => container.scrollTop,
            (value) => {
              container.scrollTop = value;
            },
            () => {
              const box = page.getBoundingClientRect();
              return box.top + live.fracY * box.height;
            },
          ) || moved;
      }
      if (!zoomAnchorSettled(errorX)) {
        const rectNow = page.getBoundingClientRect();
        const errorXNow = pageFractionVisualDelta(live.fracX, rectNow.left, rectNow.width, live.targetX);
        if (!zoomAnchorSettled(errorXNow)) {
          moved =
            correctScrollByVisual(
              errorXNow,
              () => container.scrollLeft,
              (value) => {
                container.scrollLeft = value;
              },
              () => {
                const box = page.getBoundingClientRect();
                return box.left + live.fracX * box.width;
              },
            ) || moved;
        }
      }
      if (!moved) return live;
    }
    return live;
  }

  function reportScale(value: number) {
    queueMicrotask(() => {
      if (!reportAlive || !Number.isFinite(value)) return;
      onScale?.(value);
    });
  }

  function applyExternalScale(view: PDFViewer, next: number, fresh: boolean) {
    if (!view.pdfDocument || !Number.isFinite(next)) return;
    if (fresh) {
      // A new document takes the current docZoom at the viewer's own scroll origin.
      view.currentScale = next;
      reportScale(view.currentScale);
      const container = view.container;
      commitPdfZoom?.(null, container?.scrollTop ?? 0, container?.scrollLeft ?? 0);
      return;
    }
    const current = view.currentScale > 0 ? view.currentScale : 1;
    if (Math.abs(current - next) <= 0.001) {
      reportScale(view.currentScale);
      return;
    }
    const factor = next / current;
    const container = view.container;
    if (Number.isFinite(factor) && Math.abs(factor - 1) > 1e-4 && container) {
      // Zoom about the centre, then put the same page fraction back within 0.5px.
      // A live session reuses the page and fractions instead of capturing again.
      const reused = reusePdfZoom?.(container.scrollTop, container.scrollLeft) ?? null;
      let hold = reused && resolvePdfPage(container, reused) ? reused : capturePdfHold(container);
      const box = container.getBoundingClientRect();
      view.updateScale({
        scaleFactor: factor,
        drawingDelay: 200,
        origin: pdfCentreOrigin(
          box,
          {
            left: container.clientLeft,
            top: container.clientTop,
            width: container.clientWidth,
            height: container.clientHeight,
          },
          { left: container.offsetLeft, top: container.offsetTop },
        ),
      });
      hold = settlePdfHold(container, hold);
      commitPdfZoom?.(hold, container.scrollTop, container.scrollLeft);
    } else {
      view.currentScale = next;
    }
    reportScale(view.currentScale);
  }

  $effect(() => {
    latestScale = scale;
    const live = pdfScaleLive;
    const view = pdfViewerRef;
    if (suspendScaleEffect || !live || !view?.pdfDocument) return;
    applyExternalScale(view, latestScale, false);
  });
  let tocItems: TocRow[] = [];

  function setToc(items: TocRow[]) {
    tocItems = items;
    toc = items;
    if (!items.length) {
      showTocLine = false;
      onOutlineReady?.();
      return;
    }
    // Wait until the rows exist, then let the opener scroll the active one in.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        placeTocLine();
        onOutlineReady?.();
      });
    });
  }

  /**
   * Active outline row for the middle of the PDF pane, brought into the outline
   * scroller only. Returns false when the outline exists but page boxes are not
   * measurable yet.
   */
  function syncOutline(): boolean {
    const pane = tocEl;
    const box = scroller;
    const root = host;
    if (!pane || !box || !root || tocItems.length === 0) return tocItems.length === 0;
    const boxRect = box.getBoundingClientRect();
    const pages: { pageNumber: number; top: number; bottom: number }[] = [];
    for (const node of root.querySelectorAll('.page')) {
      if (!(node instanceof HTMLElement)) continue;
      const pageNumber = Number(node.dataset.pageNumber);
      if (!pageNumber) continue;
      const rect = node.getBoundingClientRect();
      const top = rect.top - boxRect.top + box.scrollTop;
      pages.push({ pageNumber, top, bottom: top + Math.max(rect.height, 1) });
    }
    const position = readingKeyFromPages(box.scrollTop + box.clientHeight / 2, pages);
    if (position === null) return false;
    const entries: { id: string; position: number }[] = [];
    for (const item of tocItems) {
      if (item.key === null || !Number.isFinite(item.key)) continue;
      entries.push({ id: String(item.id), position: item.key });
    }
    if (!entries.length) return true;
    const id = activeTocId(entries, position);
    if (!id) return true;
    const row = pane.querySelector(`[data-toc-id="${id}"]`);
    if (!(row instanceof HTMLElement)) return false;
    scrollIntoContainer(pane, row);
    placeTocLine();
    return true;
  }

  function placeTocLine() {
    const pane = tocEl;
    const body = tocBody;
    const box = scroller;
    const root = host;
    if (!pane || !body || !box || !root || tocItems.length === 0) {
      showTocLine = false;
      return;
    }
    const boxRect = box.getBoundingClientRect();
    const pages: { pageNumber: number; top: number; bottom: number }[] = [];
    for (const node of root.querySelectorAll('.page')) {
      if (!(node instanceof HTMLElement)) continue;
      const pageNumber = Number(node.dataset.pageNumber);
      if (!pageNumber) continue;
      const rect = node.getBoundingClientRect();
      const top = rect.top - boxRect.top + box.scrollTop;
      pages.push({ pageNumber, top, bottom: top + Math.max(rect.height, 1) });
    }
    const key = readingKeyFromPages(box.scrollTop + box.clientHeight / 2, pages);
    if (key === null) {
      showTocLine = false;
      return;
    }
    const bodyRect = body.getBoundingClientRect();
    const marks = [];
    for (const item of tocItems) {
      if (item.key === null) continue;
      const row = body.querySelector(`[data-toc-id="${item.id}"]`);
      if (!(row instanceof HTMLElement)) continue;
      const rect = row.getBoundingClientRect();
      marks.push({
        content: item.key,
        index: rect.top - bodyRect.top + rect.height / 2,
      });
    }
    const y = indexMarkY(marks, key);
    if (y === null) {
      showTocLine = false;
      return;
    }
    lineTop = y;
    showTocLine = true;
  }

  function syncToc() {
    placeTocLine();
    if (!tocEl || !showTocLine) return;
    tocEl.scrollTo({ top: Math.max(0, lineTop - tocEl.clientHeight / 2), behavior: 'smooth' });
  }

  function openToc(item: TocRow) {
    if (!item.dest) return;
    gotoDest?.(item.dest);
  }

  const TOC_DEFAULT = 264;
  const TOC_MIN = 140;
  const TOC_PAGE_MIN = 220;
  const TOC_STORAGE = 'lhr-pdf-toc-width';

  function readTocWidth(): number {
    try {
      const raw = Number(localStorage.getItem(TOC_STORAGE));
      if (Number.isFinite(raw) && raw >= 140) return raw;
    } catch {
      /* ignore */
    }
    return 264;
  }

  function clampToc(raw: number): number {
    const frameWidth = frame?.clientWidth ?? window.innerWidth;
    const max = Math.max(TOC_MIN, frameWidth - TOC_PAGE_MIN);
    return Math.round(Math.min(max, Math.max(TOC_MIN, raw)));
  }

  function persistToc(width: number) {
    tocWidth = width;
    try {
      localStorage.setItem(TOC_STORAGE, String(width));
    } catch {
      /* ignore */
    }
  }

  function onTocSplitDown(event: PointerEvent) {
    event.preventDefault();
    tocDragging = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function onTocSplitMove(event: PointerEvent) {
    if (!tocDragging || !frame) return;
    tocWidth = clampToc(event.clientX - frame.getBoundingClientRect().left);
  }

  function onTocSplitUp() {
    if (!tocDragging) return;
    tocDragging = false;
    persistToc(clampToc(tocWidth));
  }

  function onTocSplitDbl() {
    persistToc(clampToc(TOC_DEFAULT));
  }

  function onTocSplitKey(event: KeyboardEvent) {
    const step = event.shiftKey ? 48 : 16;
    let next = tocWidth;
    if (event.key === 'ArrowLeft') next -= step;
    else if (event.key === 'ArrowRight') next += step;
    else if (event.key === 'Home') next = TOC_MIN;
    else if (event.key === 'End') next = (frame?.clientWidth ?? 800) - TOC_PAGE_MIN;
    else return;
    event.preventDefault();
    persistToc(clampToc(next));
  }

  onMount(() => {
    let cancelled = false;
    let activeUrl = '';
    let loadGen = 0;
    let findReady = false;
    const findQueue: Array<() => void> = [];
    const saved = new Map<PdfFindLayer, { query: string; flags: PdfFindFlags }>();
    let activeLayer: PdfFindLayer | null = null;

    let pdfjsMod: typeof import('pdfjs-dist') | null = null;
    let pdfWorker: { destroy?: () => void } | null = null;
    let pdfDoc: PDFDocumentProxy | null = null;
    let loadingTask: { destroy: () => Promise<void> } | null = null;
    let pdfViewer: PDFViewer | null = null;
    let eventBus: EventBus | null = null;
    let linkService: PDFLinkService | null = null;
    let findController: (PDFFindController & { useRegex: boolean }) | null = null;
    let FindStatePending = -1;
    let findGen = 0;
    let showGen = 0;
    /** findGen that has reported PENDING since the last search(). -1 until then. */
    let pendingStamp = -1;
    /** True after this search has dispatched `find`, so a stale event cannot land. */
    let findOpen = false;
    let goToken = 0;
    /** Last updatefindcontrolstate was PENDING. Match-count events have no state of their own. */
    let controlPending = false;
    let follow: {
      gen: number;
      layer: PdfFindLayer;
      page: number;
      pageIndex: number;
      armed: boolean;
      started: boolean;
    } | null = null;
    /** selectMatch owns the highlight until the next search, again, or clear. */
    let selectionOwned = false;
    type PdfMarkerHit = { pageIdx: number; charOffset: number; textLength: number };
    const markerHits = new Map<PdfFindLayer, PdfMarkerHit[]>();

    function report(layer: PdfFindLayer, current: number, total: number, pending: boolean) {
      onPdfFind?.({ layer, current, total, pending });
    }

    function snapshotMarkerHits(): PdfMarkerHit[] {
      const finder = findController as (PDFFindController & { _pageContents?: string[] }) | null;
      const pages = finder?.pageMatches;
      if (!pages) return [];
      const contents = finder?._pageContents;
      const hits: PdfMarkerHit[] = [];
      for (let pageIdx = 0; pageIdx < pages.length; pageIdx += 1) {
        const matches = pages[pageIdx];
        if (!Array.isArray(matches)) continue;
        const textLength = contents?.[pageIdx]?.length || 0;
        for (const match of matches) {
          hits.push({ pageIdx, charOffset: matchCharOffset(match), textLength });
        }
      }
      return hits;
    }

    function layoutMarkerLayer(layer: PdfFindLayer): number[] {
      const hits = markerHits.get(layer);
      if (!hits?.length) return [];
      const pageCount = (linkService as { pagesCount?: number } | null)?.pagesCount || 0;
      const numPages = Math.max(
        pageCount,
        hits.reduce((max, hit) => Math.max(max, hit.pageIdx + 1), 0),
      );
      const root = scroller;
      const scrollHeight = root?.scrollHeight || 0;
      return hits.map((hit) => {
        let pageTop: number | null = null;
        let pageHeight: number | null = null;
        if (root) {
          const pageEl = root.querySelector(`.page[data-page-number="${hit.pageIdx + 1}"]`);
          if (pageEl instanceof HTMLElement) {
            const rect = pageEl.getBoundingClientRect();
            if (rect.height > 0) {
              const host = root.getBoundingClientRect();
              pageTop = rect.top - host.top + root.scrollTop;
              pageHeight = rect.height;
            }
          }
        }
        return pdfMatchYFraction({
          pageTop,
          pageHeight,
          charOffset: hit.charOffset,
          textLength: hit.textLength,
          scrollHeight,
          pageIdx: hit.pageIdx,
          numPages,
        });
      });
    }

    function pdfScrollbarMetrics(): ScrollbarMetrics {
      const root = scroller;
      if (!root) return scrollbarMetrics(0, 0, 0, 0);
      return scrollbarMetrics(
        root.scrollHeight,
        root.clientHeight,
        Math.max(0, root.offsetWidth - root.clientWidth),
        Math.max(0, root.offsetHeight - root.clientHeight),
      );
    }

    function publishMarkerLayer(layer: PdfFindLayer) {
      onMatchFractions?.({ layer, fractions: layoutMarkerLayer(layer), metrics: pdfScrollbarMetrics() });
    }

    function publishMarkerLayers() {
      publishMarkerLayer('list');
      publishMarkerLayer('page');
    }

    function clearMarkerLayer(layer: PdfFindLayer) {
      markerHits.delete(layer);
      publishMarkerLayer(layer);
    }

    function runFind(layer: PdfFindLayer, previous: boolean, fresh: boolean) {
      const spec = saved.get(layer);
      const bus = eventBus;
      const finder = findController;
      if (!spec || !bus || !finder || !frame) return;
      activeLayer = layer;
      findLayer = layer;
      finder.useRegex = spec.flags.regex;
      bus.dispatch('find', {
        source: host,
        type: fresh ? 'find' : 'again',
        query: spec.query,
        caseSensitive: spec.flags.matchCase,
        entireWord: spec.flags.wholeWord && !spec.flags.regex,
        highlightAll: true,
        findPrevious: previous,
        matchDiacritics: !spec.flags.regex,
      });
    }

    function whenReady(fn: () => void) {
      if (findReady) fn();
      else findQueue.push(fn);
    }

    function showPageNumber(page: number, after?: () => void) {
      const n = Math.max(1, Math.floor(Number(page)) || 1);
      whenReady(() => {
        const view = pdfViewer as (PDFViewer & {
          currentPageNumber?: number;
          scrollPageIntoView?: (args: { pageNumber: number }) => void;
        }) | null;
        if (view) {
          if (typeof view.scrollPageIntoView === 'function') view.scrollPageIntoView({ pageNumber: n });
          else view.currentPageNumber = n;
        }
        after?.();
      });
    }

    function emitFindLand(kind: 'find' | 'match', gen: number) {
      queueMicrotask(() => {
        if (cancelled || gen !== findGen) return;
        onSearchLanded?.(kind);
      });
    }

    function emitPageLand(gen: number) {
      queueMicrotask(() => {
        if (cancelled || gen !== showGen) return;
        onSearchLanded?.('page');
      });
    }

    function findProgress(): PdfFindProgress {
      const finder = findController;
      const count = (linkService as { pagesCount?: number } | null)?.pagesCount;
      const resume = finder?._resumePageIdx;
      return {
        pageMatches: finder?.pageMatches ?? null,
        dirty: Boolean(finder?._dirtyMatch),
        pendingPages: finder?._pendingFindMatches ?? null,
        resumePageIdx: typeof resume === 'number' ? resume : null,
        pageCount: typeof count === 'number' ? count : 0,
      };
    }

    function scrollSelectedHit(pageNumber: number): boolean {
      const root = frame;
      if (!root) return false;
      const pageEl = root.querySelector(`.page[data-page-number="${pageNumber}"]`);
      const mark = pageEl?.querySelector('.highlight.selected');
      if (!(mark instanceof HTMLElement)) return false;
      mark.scrollIntoView({ block: 'center', inline: 'nearest' });
      return true;
    }

    function revealSelectedHit(pageNumber: number, gen: number, tries = 0) {
      if (gen !== findGen) return;
      if (scrollSelectedHit(pageNumber)) {
        emitFindLand('match', gen);
        return;
      }
      if (tries < 24) requestAnimationFrame(() => revealSelectedHit(pageNumber, gen, tries + 1));
      else emitFindLand('match', gen);
    }

    /**
     * PDFFindController selects the next match in #updateMatch, which is private.
     * Setting _selected / _offset / _scrollMatches and dispatching
     * updatetextlayermatches is the same write that method performs, and the
     * text layer then scrolls the .highlight.selected span into view.
     */
    function selectMatch(layer: PdfFindLayer, page: number, pageIndex: number): boolean {
      const finder = findController;
      const bus = eventBus;
      if (!finder || !bus || activeLayer !== layer) return false;
      const progress = findProgress();
      if (!pdfPageMatchesReady(progress, page)) return false;
      const target = pdfMatchTarget(progress.pageMatches, page, pageIndex);
      if (!target) {
        const gen = findGen;
        showPageNumber(page, () => emitFindLand('match', gen));
        return true;
      }
      // _offset is declared as null in the pdfjs types. The live object stores numbers.
      const nav = finder as unknown as {
        selected?: { pageIdx: number; matchIdx: number };
        _selected: { pageIdx: number; matchIdx: number };
        _offset: { pageIdx: number | null; matchIdx: number | null; wrapped: boolean };
        _scrollMatches: boolean;
        _matchesCountTotal?: number;
      };
      const isObj = (v: unknown) => typeof v === 'object' && v !== null;
      if (!isObj(nav._selected) || !isObj(nav._offset)) {
        // A pdf.js build without these internals: just show the page.
        const gen = findGen;
        showPageNumber(page, () => emitFindLand('match', gen));
        return true;
      }
      const prev = nav.selected?.pageIdx ?? nav._selected?.pageIdx ?? -1;
      nav._selected = { pageIdx: target.pageIdx, matchIdx: target.matchIdx };
      nav._offset = { pageIdx: target.pageIdx, matchIdx: target.matchIdx, wrapped: false };
      nav._scrollMatches = true;
      // Scroll the page first. The highlight scroll runs after, once the text layer paints.
      showPageNumber(page);
      if (prev !== -1 && prev !== target.pageIdx) {
        bus.dispatch('updatetextlayermatches', { source: finder, pageIndex: prev });
      }
      bus.dispatch('updatetextlayermatches', { source: finder, pageIndex: target.pageIdx });
      const pages = finder.pageMatches ?? [];
      selectionOwned = true;
      const counts = pdfReportedCounts({
        eventCurrent: 0,
        eventTotal: 0,
        selected: target,
        pageMatches: pages,
        matchesCountTotal: nav._matchesCountTotal,
        preferSelected: true,
      });
      report(layer, counts.current, counts.total, false);
      revealSelectedHit(page, findGen);
      return true;
    }

    function matchHeld(page: number, pageIndex: number): boolean | null {
      const progress = findProgress();
      if (progress.dirty || !pdfPageMatchesReady(progress, page)) return null;
      const target = pdfMatchTarget(progress.pageMatches, page, pageIndex);
      if (!target) return true;
      const selected = findController?._selected;
      return Boolean(selected && selected.pageIdx === target.pageIdx && selected.matchIdx === target.matchIdx);
    }

    function watchMatch(layer: PdfFindLayer, page: number, pageIndex: number, gen: number) {
      const token = ++goToken;
      const attempt = (tries: number) => {
        if (token !== goToken || gen !== findGen) return;
        if (selectMatch(layer, page, pageIndex)) {
          // The find walk can still clear _selected when a queued page finishes.
          setTimeout(() => {
            if (token !== goToken || gen !== findGen || tries > 200) return;
            if (matchHeld(page, pageIndex) !== true) attempt(tries + 1);
          }, 50);
          return;
        }
        if (pdfFindSettled(findProgress()) || tries > 200) {
          showPageNumber(page, () => emitFindLand('match', gen));
          return;
        }
        setTimeout(() => attempt(tries + 1), 100);
      };
      whenReady(() => attempt(0));
    }

    function jumpOf(jump: PdfMatchJump | null | undefined, layer: PdfFindLayer, gen: number) {
      if (!jump || !Number.isInteger(jump.page) || jump.page < 1) return null;
      if (!Number.isInteger(jump.pageIndex) || jump.pageIndex < 0) return null;
      return { gen, layer, page: jump.page, pageIndex: jump.pageIndex, armed: false, started: false };
    }

    function maybeFollow(pending: boolean) {
      const goal = follow;
      if (!goal || goal.gen !== findGen) return;
      if (pending) {
        goal.armed = true;
        return;
      }
      if (!goal.armed || goal.started) return;
      goal.started = true;
      watchMatch(goal.layer, goal.page, goal.pageIndex, goal.gen);
    }

    const api: PdfFindApi = {
      search(layer, query, flags, jump) {
        const text = query.trim();
        const gen = ++findGen;
        pendingStamp = -1;
        findOpen = false;
        goToken += 1;
        if (!text) {
          follow = null;
          api.clear(layer);
          return;
        }
        follow = jumpOf(jump, layer, gen);
        saved.set(layer, { query: text, flags });
        selectionOwned = false;
        clearMarkerLayer(layer);
        whenReady(() => {
          if (gen !== findGen) return;
          findOpen = true;
          // report() below is the PENDING signal for this search. Stamp it now so a
          // finder that skips a later PENDING event still counts as settled.
          pendingStamp = gen;
          controlPending = true;
          report(layer, 0, 0, true);
          runFind(layer, false, true);
        });
      },
      again(layer, previous) {
        if (!saved.get(layer)) return;
        follow = null;
        selectionOwned = false;
        goToken += 1;
        whenReady(() => runFind(layer, previous, activeLayer !== layer));
      },
      clear(layer) {
        saved.delete(layer);
        if (follow?.layer === layer) follow = null;
        selectionOwned = false;
        clearMarkerLayer(layer);
        goToken += 1;
        whenReady(() => {
          if (activeLayer === layer) {
            activeLayer = null;
            findLayer = null;
            eventBus?.dispatch('findbarclose', { source: host });
          }
          report(layer, 0, 0, false);
        });
      },
      showPage(page: number) {
        const gen = ++showGen;
        showPageNumber(page, () => emitPageLand(gen));
      },
      goToMatch(layer, page, pageIndex) {
        follow = null;
        selectionOwned = false;
        watchMatch(layer, page, pageIndex, findGen);
      },
    };
    onApi?.(api);

    function onFindEvent(
      evt: { state?: number; matchesCount?: { current?: number; total?: number } },
      fromControl: boolean,
    ) {
      const layer = activeLayer;
      if (!layer || !evt.matchesCount) return;
      const pending = fromControl ? evt.state === FindStatePending : controlPending;
      if (fromControl) controlPending = pending;
      const finder = findController as (PDFFindController & {
        _selected?: { pageIdx: number; matchIdx: number };
        _matchesCountTotal?: number;
      }) | null;
      const followActive = Boolean(follow && follow.layer === layer);
      const counts = pdfReportedCounts({
        eventCurrent: evt.matchesCount.current || 0,
        eventTotal: evt.matchesCount.total || 0,
        selected: finder?._selected ?? null,
        pageMatches: finder?.pageMatches,
        matchesCountTotal: finder?._matchesCountTotal,
        preferSelected: selectionOwned || followActive,
      });
      report(layer, counts.current, counts.total, pending);
      if (!pending) {
        markerHits.set(layer, snapshotMarkerHits());
        publishMarkerLayer(layer);
      }
      if (layer === follow?.layer) maybeFollow(pending);
      // A chosen hit lands from revealSelectedHit after that scroll. A find with
      // no follow lands here, once, after PENDING has been seen for this search.
      if (!findOpen) return;
      if (pending) pendingStamp = findGen;
      else if (pendingStamp === findGen && !follow?.started) {
        pendingStamp = -1;
        emitFindLand('find', findGen);
      }
    }

    async function ensureEngine() {
      if (pdfjsMod && pdfWorker && pdfViewer) return pdfjsMod;
      const pdfjs = await import('pdfjs-dist');
      // The viewer bundle reads this global while it loads. Set it before that import.
      (globalThis as typeof globalThis & { pdfjsLib: typeof pdfjs }).pdfjsLib = pdfjs;
      const viewer = await import('pdfjs-dist/web/pdf_viewer.mjs');
      const WorkerCtor = (await import('pdfjs-dist/build/pdf.worker.min.mjs?worker')).default;
      const port = new WorkerCtor();
      const worker = pdfjs.PDFWorker.create({ port });
      pdfjsMod = pdfjs;
      pdfWorker = worker;
      if (!frame || !host || !scroller) return pdfjs;
      const bus = new viewer.EventBus();
      const links = new viewer.PDFLinkService({ eventBus: bus });
      links.externalLinkEnabled = false;
      const finder = makeFinder(viewer.PDFFindController, links, bus);
      const view = new viewer.PDFViewer({
        container: scroller,
        viewer: host,
        eventBus: bus,
        linkService: links,
        findController: finder,
        textLayerMode: TEXT_LAYER,
        annotationMode: ANNOTATIONS,
        annotationEditorMode: NO_EDITOR,
        removePageBorders: true,
        enableAutoLinking: false,
        supportsPinchToZoom: false,
        imagesRightClickMinSize: -1,
        l10n: quietL10n as never,
      });
      links.setViewer(view);
      bus.on('updatefindcontrolstate', (evt: { state?: number; matchesCount?: { current?: number; total?: number } }) => {
        onFindEvent(evt, true);
      });
      bus.on('updatefindmatchescount', (evt: { matchesCount?: { current?: number; total?: number } }) => {
        onFindEvent(evt, false);
      });
      bus.on('pagesinit', () => {
        // Apply docZoom now. A user open resets it before load; a reload of
        // this PDF leaves it alone. Actual size when that value is 1.
        suspendScaleEffect = true;
        pdfScaleLive = true;
        if (pdfViewer) applyExternalScale(pdfViewer, latestScale, true);
        suspendScaleEffect = false;
        placeTocLine();
        publishMarkerLayers();
      });
      bus.on('pagesloaded', () => {
        publishMarkerLayers();
      });
      bus.on('scalechanging', (evt: { scale?: number }) => {
        placeTocLine();
        if (typeof evt?.scale === 'number') reportScale(evt.scale);
        publishMarkerLayers();
      });
      FindStatePending = viewer.FindState.PENDING;
      eventBus = bus;
      linkService = links;
      findController = finder;
      pdfViewer = view;
      pdfViewerRef = view;
      gotoDest = (dest) => {
        void links.goToDestination(dest);
      };
      return pdfjs;
    }

    function flushFind() {
      findReady = true;
      const queued = findQueue.splice(0);
      for (const fn of queued) fn();
    }

    async function countLoadedPages(pdf: { numPages: number; getPage: (n: number) => Promise<unknown> }, gen: number, url: string) {
      const total = pdf.numPages;
      for (let n = 1; n <= total; n++) {
        if (cancelled || gen !== loadGen || url !== activeUrl) return;
        try {
          await pdf.getPage(n);
        } catch {
          /* keep counting so the label can finish */
        }
        if (cancelled || gen !== loadGen || url !== activeUrl) return;
        onPageProgress?.(n, total, url);
        if (n % 12 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    async function loadOutline(pdf: PDFDocumentProxy, gen: number, url: string) {
      try {
        const outline = await pdf.getOutline?.();
        if (cancelled || gen !== loadGen || url !== activeUrl) return;
        if (!outline?.length) {
          setToc([]);
          return;
        }
        let labels: string[] | null = null;
        try {
          labels = (await pdf.getPageLabels?.()) ?? null;
        } catch {
          labels = null;
        }
        if (cancelled || gen !== loadGen || url !== activeUrl) return;
        const views = new Map<number, number[]>();
        const rows = await buildToc(
          outline as OutlineNode[],
          async (dest) => {
            if (!dest || cancelled || gen !== loadGen) return null;
            let explicit: unknown[] | null = Array.isArray(dest) ? dest : null;
            if (typeof dest === 'string') {
              try {
                explicit = (await pdf.getDestination?.(dest)) ?? null;
              } catch {
                return null;
              }
            }
            if (!explicit?.length || cancelled || gen !== loadGen) return null;
            const destRef = explicit[0];
            let pageIndex = -1;
            if (destRef && typeof destRef === 'object') {
              try {
                pageIndex = await pdf.getPageIndex(destRef as { num: number; gen: number });
              } catch {
                return null;
              }
            } else if (typeof destRef === 'number' && Number.isInteger(destRef)) {
              pageIndex = destRef;
            } else {
              return null;
            }
            if (pageIndex < 0) return null;
            let fraction = 0;
            const top = destTop(explicit);
            if (top !== null && pdf.getPage) {
              try {
                let viewBox = views.get(pageIndex);
                if (!viewBox) {
                  viewBox = (await pdf.getPage(pageIndex + 1)).view;
                  views.set(pageIndex, viewBox);
                }
                fraction = topFraction(viewBox, top);
              } catch {
                fraction = 0;
              }
            }
            return { page: pageIndex + 1, fraction };
          },
          (page) => labels?.[page - 1] || String(page),
        );
        if (cancelled || gen !== loadGen || url !== activeUrl) return;
        setToc(rows);
        requestAnimationFrame(() => placeTocLine());
      } catch {
        if (!cancelled && gen === loadGen) setToc([]);
      }
    }

    loadUrl = async (url: string) => {
      pdfScaleLive = false;
      activeUrl = url;
      commitPdfZoom?.(null, scroller?.scrollTop ?? 0, scroller?.scrollLeft ?? 0);
      const gen = ++loadGen;
      error = null;
      loading = true;
      findReady = false;
      activeLayer = null;
      findLayer = null;
      follow = null;
      selectionOwned = false;
      markerHits.clear();
      publishMarkerLayers();
      findGen += 1;
      showGen += 1;
      pendingStamp = -1;
      findOpen = false;
      goToken += 1;
      setToc([]);
      try {
        const pdfjs = await ensureEngine();
        if (cancelled || gen !== loadGen || !pdfViewer || !linkService) return;
        const worker = pdfWorker;
        if (!worker) return;
        const previous = pdfDoc;
        const task = pdfjs.getDocument({
          url,
          worker: worker as never,
          enableXfa: false,
        });
        loadingTask = task;
        const pdf = await task.promise;
        if (cancelled || gen !== loadGen) {
          try {
            await pdf.cleanup?.();
          } catch {
            /* ignore */
          }
          return;
        }
        pdfDoc = pdf;
        onPageProgress?.(0, pdf.numPages, url);
        linkService.setDocument(pdf);
        pdfViewer.setDocument(pdf);
        void loadOutline(pdf, gen, url);
        const ready = pdfViewer.onePageRendered;
        if (ready) {
          void ready.then(() => {
            if (cancelled || gen !== loadGen || url !== activeUrl) return;
            loading = false;
            void countLoadedPages(pdf, gen, url);
            flushFind();
            if (host) onReady?.(host);
            onSettled?.(url);
          });
        } else {
          void countLoadedPages(pdf, gen, url);
        }
        try {
          await previous?.cleanup?.();
        } catch {
          /* ignore */
        }
      } catch (e) {
        if (cancelled || gen !== loadGen) return;
        loading = false;
        findReady = false;
        error = e instanceof Error ? e.message : String(e);
        onSettled?.(url);
      }
    };

    function onWheel(event: WheelEvent) {
      if (tocEl && event.target instanceof Node && tocEl.contains(event.target)) return;
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      onZoomWheel?.(event);
    }

    if (frame) frame.addEventListener('wheel', onWheel, { passive: false });
    const onPdfScroll = () => placeTocLine();
    scroller?.addEventListener('scroll', onPdfScroll, { passive: true });
    let markerObserver: ResizeObserver | null = null;
    if (scroller && typeof ResizeObserver !== 'undefined') {
      markerObserver = new ResizeObserver(() => publishMarkerLayers());
      markerObserver.observe(scroller);
      // Page boxes grow the inner viewer after pagesinit; the scroller's own box does not.
      if (host) markerObserver.observe(host);
    }
    viewerReady = true;
    onContentsSync?.(syncOutline);

    return () => {
      cancelled = true;
      reportAlive = false;
      findGen += 1;
      showGen += 1;
      onContentsSync?.(null);
      loadGen += 1;
      gotoDest = null;
      pdfViewerRef = null;
      pdfScaleLive = false;
      frame?.removeEventListener('wheel', onWheel);
      scroller?.removeEventListener('scroll', onPdfScroll);
      markerObserver?.disconnect();
      try {
        pdfViewer?.cleanup();
      } catch {
        /* ignore */
      }
      try {
        void loadingTask?.destroy();
      } catch {
        /* ignore */
      }
      try {
        pdfWorker?.destroy?.();
      } catch {
        /* ignore */
      }
    };
  });

  $effect(() => {
    if (!viewerReady) return;
    const url = src;
    void loadUrl(url);
  });

  function onPdfContextMenu(event: MouseEvent) {
    const text = selectedTextIn(host) || wordAtPoint(document, event.clientX, event.clientY);
    const pageEl = event.target instanceof Element ? event.target.closest('.page') : null;
    const imgNode = pageEl?.querySelector('img');
    const canvasNode = pageEl?.querySelector('canvas');
    const img = event.target instanceof HTMLImageElement ? event.target : imgNode instanceof HTMLImageElement ? imgNode : null;
    const canvas =
      event.target instanceof HTMLCanvasElement ? event.target : canvasNode instanceof HTMLCanvasElement ? canvasNode : null;
    if (!text && !img && !canvas) return;
    event.preventDefault();
    event.stopPropagation();
    copyMenu = {
      x: event.clientX,
      y: event.clientY,
      text,
      image: text ? null : img,
      canvas: text || img ? null : canvas,
    };
  }

  async function copyPdfSelection() {
    const menu = copyMenu;
    if (!menu) return;
    try {
      if (menu.text) await copyToClipboard(menu.text);
      else if (menu.image) await copyImageToClipboard(menu.image);
      else if (menu.canvas) {
        const blob = await new Promise<Blob | null>((resolve) => menu.canvas?.toBlob(resolve, 'image/png'));
        if (blob) await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }
    } catch {
      if (menu.text) await copyToClipboard(menu.text);
    }
    copyMenu = null;
  }

  const quietL10n = {
    getLanguage: () => 'en-US',
    getDirection: () => 'ltr',
    get: async (key: string) => key,
    translate: async () => {},
    pause: () => {},
    resume: () => {},
    destroy: () => {},
  };

  function makeFinder(
    Base: new (opts: { linkService: PDFLinkService; eventBus: EventBus; delay?: number }) => PDFFindController,
    links: PDFLinkService,
    bus: EventBus,
  ): PDFFindController & { useRegex: boolean } {
    const finder = new Base({ linkService: links, eventBus: bus, delay: 0 }) as PDFFindController & {
      useRegex: boolean;
    };
    const stockMatch = finder.match.bind(finder);
    finder.useRegex = false;
    finder.match = function (query, pageContent, pageIndex) {
      const state = this.state as { query?: string | string[]; caseSensitive?: boolean; entireWord?: boolean } | null;
      if (!this.useRegex || !state || typeof state.query !== 'string') {
        return stockMatch(query, pageContent, pageIndex);
      }
      let re: RegExp;
      try {
        re = new RegExp(state.query, state.caseSensitive ? 'g' : 'gi');
      } catch {
        return [];
      }
      const matches: { index: number; length: number }[] = [];
      re.lastIndex = 0;
      let found: RegExpExecArray | null;
      while ((found = re.exec(pageContent)) !== null) {
        if (!found[0]) {
          re.lastIndex += 1;
          continue;
        }
        if (state.entireWord && !wholeWordAt(pageContent, found.index, found[0].length)) continue;
        matches.push({ index: found.index, length: found[0].length });
      }
      return matches;
    };
    return finder;
  }

  function wholeWordAt(content: string, start: number, length: number): boolean {
    const word = /[\p{L}\p{N}_]/u;
    const before = start > 0 ? content[start - 1] : '';
    const after = content[start + length] || '';
    if (before && word.test(before)) return false;
    if (after && word.test(after)) return false;
    return true;
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="pdf-frame doc-frame"
  class:pdf-frame-overlay={overlay}
  class:pdf-has-toc={toc.length > 0}
  class:toc-dragging={tocDragging}
  style:--toc-width="{tocWidth}px"
  class:find-list={findLayer === 'list'}
  class:find-page={findLayer === 'page'}
  bind:this={frame}
  role="document"
  oncontextmenu={onPdfContextMenu}
>
  {#if toc.length}
    <aside class="pdf-toc" bind:this={tocEl} aria-label="Contents">
      <div class="pdf-toc-body" bind:this={tocBody}>
        <div class="pdf-toc-line" class:on={showTocLine} style:top="{lineTop}px"></div>
        <button
          class="pdf-toc-sync"
          type="button"
          title="Scroll the contents to the place shown in the PDF"
          onclick={syncToc}
        >Index</button>
        {#each toc as item (item.id)}
          <button
            class="pdf-toc-item"
            type="button"
            data-toc-id={item.id}
            style:padding-left="{0.45 + item.depth * 0.75}rem"
            title={item.page ? `${item.title} — page ${item.label}` : item.title}
            disabled={!item.dest}
            onclick={() => openToc(item)}
          >
            <span class="pdf-toc-title">{item.title}</span>
            {#if item.label}<span class="pdf-toc-page">{item.label}</span>{/if}
          </button>
        {/each}
      </div>
    </aside>
    <button
      class="pdf-toc-split"
      class:active={tocDragging}
      type="button"
      aria-label="Resize contents"
      title="Drag to resize. Double-click to reset."
      onpointerdown={onTocSplitDown}
      onpointermove={onTocSplitMove}
      onpointerup={onTocSplitUp}
      onpointercancel={onTocSplitUp}
      ondblclick={onTocSplitDbl}
      onkeydown={onTocSplitKey}
    ></button>
  {/if}
  <div class="pdf-scroll" bind:this={scroller}>
    <div class="pdf-pages pdfViewer" bind:this={host}></div>
  </div>
  {#if loading}
    <div class="pdf-loading" role="status" aria-label="Loading PDF">
      <span class="pdf-loading-spinner"></span>
    </div>
  {/if}
  {#if error}
    <div class="pdf-status error">{error}</div>
  {/if}
</div>
{#if copyMenu}
  <CopyPopup
    x={copyMenu.x}
    y={copyMenu.y}
    onCopy={copyPdfSelection}
    {onBookmark}
    onClose={() => (copyMenu = null)}
  />
{/if}
