<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import SearchField from './lib/SearchField.svelte';
  import SearchMarkers from './lib/SearchMarkers.svelte';
  import SearchResults from './lib/SearchResults.svelte';
  import PathContextMenu from './lib/PathContextMenu.svelte';
  import ProjectContextMenu from './lib/ProjectContextMenu.svelte';
  import { api, historyFromUnknown, searchFlagsFromUnknown, setApiProject, viewUrl, windowsFullPath, windowsRelPath, type DocumentHit, type Project, type Root, type SearchHistoryItem, type SearchWorker, type Settings, type TreeNode } from './lib/api';
  import PdfViewer, { type PdfFindApi, type PdfFindLayer, type PdfMatchJump, type PdfSearchLand, type PdfZoomAnchor } from './lib/PdfViewer.svelte';
  import { applyFinds, reveal } from './lib/pageFind';
  import HelpDialog from './lib/HelpDialog.svelte';
  import { copyImageToClipboard, copyToClipboard, selectedTextIn, wordAtPoint } from './lib/wordAtPoint';
  import { hashForSameFile, revealHash } from './lib/inPageLink';
  import { attachSideIndex, type ContentsZoomAnchor, type SideIndexController } from './lib/sideIndex';
  import { activeTocId, scrollIntoContainer, tocOpenMark, tocOpenPlan, tocOpenReady, type TocOpenPlan } from './lib/tocSync';
  import { focusFirstMenuItem, onMenuKeydown } from './lib/menuKeys';
  import BookmarkEditor from './lib/BookmarkEditor.svelte';
  import BookmarksPanel from './lib/BookmarksPanel.svelte';
  import BookmarkContextMenu from './lib/BookmarkContextMenu.svelte';
  import {
    anchorAfterExactRefind,
    anchorFromRange,
    anchorFromViewport,
    captureHtmlReading,
    clearHighlights,
    handleBookmarkShortcut,
    nextStoredStatus,
    pdfAnchor,
    pdfReadingPosition,
    refreshHighlights,
    resolveInDocument,
    resolveInPdf,
    restoreHtmlReading,
    restorePdfPosition,
    scrollToResolution,
    watchHighlights,
    buildTextIndex,
    type Anchor,
    type BookmarkKind,
    type BookmarkStatus,
    type HighlightResult,
    type HighlightTarget,
    type ReadingPosition,
  } from './lib/anchor';
  import {
    BOOKMARKS_READ_ONLY_NOTICE,
    bookmarkTreeStorageKey,
    bookmarksApi,
    loadBookmarkTreePrefs,
    migrateBookmarkView,
    normalizeBookmarkView,
    type Bookmark,
    type BookmarkTreePrefs,
    type BookmarkView,
    type ReadingPositionRow,
  } from './lib/bookmarksApi';
  import {
    applyWheelZoom,
    axisCanScroll,
    correctScrollByVisual,
    pageFraction,
    pageFractionVisualDelta,
    paneCentre,
    sameZoomSession,
    zoomAfterOpen,
    zoomAnchorSettled,
    zoomFromDrag,
    zoomFromKey,
    zoomKeyCommand,
    zoomReadout,
    clampDocZoom,
    ZOOM_ANCHOR_ITERS,
    type ZoomSessionPositions,
    type ZoomSessionSnapshot,
  } from './lib/docZoom';
  import {
    fallbackResolution,
    locateHit,
    markContextFromElement,
    markIndexForRange,
    openFileMatchCount,
    persistSearchPanel,
    readSearchPanel,
    type ContextLength,
    type FileRef,
    type HitSnippet,
  } from './lib/searchHits';
  import { autofocusFirst } from './lib/autofocusFirst';
  import { findCounterLabel, shouldAcceptIframeLoad } from './lib/findCounter';
  import {
    emptyScrollbarMetrics,
    filterBodyMarks,
    htmlMarkFraction,
    isInsideTableOfContents,
    scrollbarMetrics,
    zoomedScrollbarSize,
    type ScrollbarMetrics,
  } from './lib/searchMarkers';

  let roots = $state<Root[]>([]);
  let projects = $state<Project[]>([]);
  let currentSlug = $state<string | null>(null);
  let projectDialog = $state<'new' | 'rename' | null>(null);
  let projectNameDraft = $state('');
  let projectFolderDraft = $state('');
  let projectsEpoch = $state(0);
  let tree = $state<TreeNode[]>([]);
  let fileCount = $state(0);
  let searchWorkers = $state<SearchWorker[]>([]);
  let truncated = $state(false);
  let query = $state('');
  let treeRegex = $state(false);
  let treeMatchCase = $state(false);
  let treeWholeWord = $state(false);
  let pageRegex = $state(false);
  let pageMatchCase = $state(false);
  let pageWholeWord = $state(false);
  let appliedQuery = $state('');
  let appliedFlags = $state('');
  let searching = $state(false);
  let searchHistory = $state<SearchHistoryItem[]>([]);
  let pageHistory = $state<SearchHistoryItem[]>([]);
  let selected = $state<DocumentHit | null>(null);
  let openingKey = $state<string | null>(null);
  let loadedKey = $state<string | null>(null);
  let pageSummary = $state('');
  let loading = $state(true);
  let error = $state<string | null>(null);
  let version = $state('');
  let serverOk = $state(true);
  /** Scale of the open document only. Not saved. 1 is 100%. */
  let docZoom = $state(1);
  /** Fraction of a percent dropped by the integer snap, so trackpad ticks add up. */
  let wheelRemainder = 0;

  const zoomScrub = {
    pointerId: -1,
    startY: 0,
    startZoom: 1,
    dragging: false,
  };

  function setDocZoom(value: number) {
    docZoom = clampDocZoom(value);
    if (selected && isPdfHit(selected)) return;
    applyHtmlZoom();
  }

  /**
   * One zoom gesture. Anchors stay until the document changes or something
   * scrolls by more than a pixel, so a clamped step and tiny drag steps
   * still land back on the same content point.
   */
  type ZoomSession = {
    snapshot: ZoomSessionSnapshot;
    html: HtmlZoomAnchor | null;
    contents: ContentsZoomAnchor | null;
    pdf: PdfZoomAnchor | null;
  };

  let zoomSession: ZoomSession | null = null;

  type HtmlAnchorBox = { left: number; top: number; width: number; height: number };

  /** One character when `character` is set, otherwise the element box. Fractions are of that box. */
  type HtmlZoomAnchor = {
    node: Node;
    offset: number;
    character: boolean;
    fx: number;
    fy: number;
    targetX: number;
    targetY: number;
  };

  /**
   * Zoom the HTML document about the centre of the iframe's visible area.
   * The anchor is a fraction of a one-character box (or the element box).
   * getBoundingClientRect is visual pixels. scrollTop is not assumed: a probe
   * measures visual pixels per scroll unit. The contents hold runs in the
   * same turn and redraws the blue line once, after both corrections.
   */
  function applyHtmlZoom() {
    const doc = iframeDoc();
    const root = doc?.documentElement;
    if (!doc || !root || !selected || isPdfHit(selected)) return;
    const now = htmlZoomSnapshot();
    const reuse = sameZoomSession(zoomSession?.snapshot, now) ? zoomSession : null;
    const contentsReuse = reuse?.contents?.link.isConnected ? reuse.contents : null;
    const heldHtmlAnchor = reuse?.html ?? null;
    const hold = sideIndexCtl?.beginZoom(contentsReuse) ?? null;
    let anchor: HtmlZoomAnchor | null = null;
    try {
      anchor = htmlAnchorLive(doc, heldHtmlAnchor)
        ? heldHtmlAnchor
        : captureHtmlAnchor(doc, sideIndexCtl?.contentsElement() ?? null);
      root.style.setProperty('zoom', String(docZoom));
      if (anchor) settleHtmlAnchor(doc, anchor);
    } finally {
      const ended = sideIndexCtl?.endZoom(hold) ?? { anchor: null, scrollTop: null };
      commitHtmlZoomSession(anchor, ended.anchor);
    }
    refreshHtmlMarkers();
  }

  /** Visible centre, excluding scrollbars. clientWidth/clientHeight are visual pixels. */
  function iframePaneCentre(doc: Document): { x: number; y: number } | null {
    const view = doc.defaultView;
    if (!view) return null;
    const root = doc.documentElement;
    const width = root.clientWidth > 0 ? root.clientWidth : view.innerWidth;
    const height = root.clientHeight > 0 ? root.clientHeight : view.innerHeight;
    if (width <= 0 || height <= 0) return null;
    return paneCentre(width, height);
  }

  function inIframeView(view: Window, x: number, y: number): boolean {
    return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x < view.innerWidth && y < view.innerHeight;
  }

  function elementOfNode(node: Node | null): Element | null {
    if (!node) return null;
    return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  }

  function blockedZoomAnchor(el: Element | null, doc: Document, index: HTMLElement | null): boolean {
    if (!el) return true;
    if (index?.contains(el)) return true;
    if (el.closest('[data-lhr-index-ui]')) return true;
    const view = doc.defaultView;
    if (!view) return true;
    let node: Element | null = el;
    while (node && node !== doc.documentElement) {
      const pos = view.getComputedStyle(node).position;
      if (pos === 'fixed' || pos === 'sticky') return true;
      node = node.parentElement;
    }
    return false;
  }

  function caretRangeAt(doc: Document, x: number, y: number): Range | null {
    try {
      const range = doc.caretRangeFromPoint(x, y);
      if (range) return range;
    } catch {
      /* fall through to caretPositionFromPoint */
    }
    try {
      const pos = doc.caretPositionFromPoint(x, y);
      if (!pos) return null;
      const range = doc.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
      return range;
    } catch {
      return null;
    }
  }

  function usableBox(rect: { left: number; top: number; width: number; height: number } | null): HtmlAnchorBox | null {
    if (!rect) return null;
    if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) return null;
    if (!(rect.width > 0) && !(rect.height > 0)) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  /** One character at `offset`. A zero width cannot correct horizontal scroll. */
  function characterBox(doc: Document, node: Node, offset: number): HtmlAnchorBox | null {
    if (node.nodeType !== Node.TEXT_NODE || !node.isConnected) return null;
    const text = node.textContent ?? '';
    const at = Math.max(0, Math.min(offset, text.length));
    const range = doc.createRange();
    try {
      if (at < text.length) {
        range.setStart(node, at);
        range.setEnd(node, at + 1);
      } else if (at > 0) {
        range.setStart(node, at - 1);
        range.setEnd(node, at);
      } else {
        return null;
      }
    } catch {
      return null;
    }
    const box = usableBox(range.getBoundingClientRect());
    if (!box || !(box.width > 0)) return null;
    return box;
  }

  function readHtmlAnchorBox(doc: Document, anchor: HtmlZoomAnchor): HtmlAnchorBox | null {
    if (!anchor.node.isConnected || anchor.node.ownerDocument !== doc) return null;
    if (anchor.character) return characterBox(doc, anchor.node, anchor.offset);
    return usableBox(elementOfNode(anchor.node)?.getBoundingClientRect() ?? null);
  }

  function htmlAnchorLive(doc: Document, anchor: HtmlZoomAnchor | null | undefined): anchor is HtmlZoomAnchor {
    return Boolean(anchor && anchor.node.isConnected && anchor.node.ownerDocument === doc);
  }

  /**
   * Node under a hit-test point. Fractions are taken later against the pane
   * centre, which may sit outside this box when the centre is over the contents.
   */
  function pickHtmlNode(
    doc: Document,
    x: number,
    y: number,
    index: HTMLElement | null,
  ): { node: Node; offset: number; character: boolean } | null {
    const view = doc.defaultView;
    if (!view || !inIframeView(view, x, y)) return null;
    const range = caretRangeAt(doc, x, y);
    if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
      const el = elementOfNode(range.startContainer);
      if (!blockedZoomAnchor(el, doc, index) && characterBox(doc, range.startContainer, range.startOffset)) {
        return { node: range.startContainer, offset: range.startOffset, character: true };
      }
    }
    const hit = doc.elementFromPoint(x, y);
    if (hit && hit !== doc.documentElement && hit !== doc.body && !blockedZoomAnchor(hit, doc, index)) {
      if (usableBox(hit.getBoundingClientRect())) return { node: hit, offset: 0, character: false };
    }
    return null;
  }

  function anchorFromPick(
    doc: Document,
    picked: { node: Node; offset: number; character: boolean },
    centre: { x: number; y: number },
  ): HtmlZoomAnchor | null {
    const draft: HtmlZoomAnchor = { ...picked, fx: 0, fy: 0, targetX: centre.x, targetY: centre.y };
    const box = readHtmlAnchorBox(doc, draft);
    if (!box) return null;
    // Fraction of the box, not the corner. A full-width block's left edge
    // stays at -scrollLeft, so a corner error never corrects X.
    return {
      ...draft,
      fx: pageFraction(centre.x, box.left, box.width),
      fy: pageFraction(centre.y, box.top, box.height),
    };
  }

  function captureHtmlAnchor(doc: Document, index: HTMLElement | null): HtmlZoomAnchor | null {
    const view = doc.defaultView;
    const centre = iframePaneCentre(doc);
    if (!view || !centre) return null;
    let picked = pickHtmlNode(doc, centre.x, centre.y, index);
    if (!picked && index) {
      const pane = index.getBoundingClientRect();
      picked = pickHtmlNode(doc, pane.right + 12, centre.y, index);
    }
    if (!picked && doc.body && !blockedZoomAnchor(doc.body, doc, index)) {
      picked = { node: doc.body, offset: 0, character: false };
    }
    if (!picked) return null;
    return anchorFromPick(doc, picked, centre);
  }

  function settleHtmlAnchor(doc: Document, anchor: HtmlZoomAnchor) {
    const scrolling = (doc.scrollingElement ?? doc.documentElement) as HTMLElement;
    for (let i = 0; i < ZOOM_ANCHOR_ITERS; i++) {
      const box = readHtmlAnchorBox(doc, anchor);
      if (!box) return;
      const errorX = pageFractionVisualDelta(anchor.fx, box.left, box.width, anchor.targetX);
      const errorY = pageFractionVisualDelta(anchor.fy, box.top, box.height, anchor.targetY);
      const needX = axisCanScroll(scrolling.scrollLeft, scrolling.scrollWidth, scrolling.clientWidth) && !zoomAnchorSettled(errorX);
      const needY = axisCanScroll(scrolling.scrollTop, scrolling.scrollHeight, scrolling.clientHeight) && !zoomAnchorSettled(errorY);
      if (!needX && !needY) return;
      let moved = false;
      if (needY) {
        moved =
          correctScrollByVisual(
            errorY,
            () => scrolling.scrollTop,
            (value) => {
              scrolling.scrollTop = value;
            },
            () => {
              const next = readHtmlAnchorBox(doc, anchor);
              return next ? next.top + anchor.fy * next.height : null;
            },
          ) || moved;
      }
      if (needX) {
        const again = readHtmlAnchorBox(doc, anchor);
        const errorXNow = again ? pageFractionVisualDelta(anchor.fx, again.left, again.width, anchor.targetX) : 0;
        if (
          again &&
          axisCanScroll(scrolling.scrollLeft, scrolling.scrollWidth, scrolling.clientWidth) &&
          !zoomAnchorSettled(errorXNow)
        ) {
          moved =
            correctScrollByVisual(
              errorXNow,
              () => scrolling.scrollLeft,
              (value) => {
                scrolling.scrollLeft = value;
              },
              () => {
                const next = readHtmlAnchorBox(doc, anchor);
                return next ? next.left + anchor.fx * next.width : null;
              },
            ) || moved;
        }
      }
      if (!moved) return;
    }
  }

  function documentZoomId(): string {
    return selected ? docKey(selected) : '';
  }

  function readZoomScroll(pdf: { top: number; left: number } | null): ZoomSessionPositions {
    if (selected && isPdfHit(selected)) {
      return {
        documentTop: null,
        documentLeft: null,
        contentsTop: null,
        pdfTop: pdf ? pdf.top : null,
        pdfLeft: pdf ? pdf.left : null,
      };
    }
    const doc = iframeDoc();
    const scrolling = (doc?.scrollingElement ?? doc?.documentElement) as HTMLElement | null;
    if (!doc || !scrolling) {
      return { documentTop: null, documentLeft: null, contentsTop: null, pdfTop: null, pdfLeft: null };
    }
    return {
      documentTop: scrolling.scrollTop,
      documentLeft: scrolling.scrollLeft,
      contentsTop: sideIndexCtl?.contentsScrollTop() ?? null,
      pdfTop: null,
      pdfLeft: null,
    };
  }

  function htmlZoomSnapshot(): ZoomSessionSnapshot {
    return { id: documentZoomId(), scroll: readZoomScroll(null) };
  }

  function commitHtmlZoomSession(html: HtmlZoomAnchor | null, contents: ContentsZoomAnchor | null) {
    const id = documentZoomId();
    if (!id || !selected || isPdfHit(selected)) return;
    zoomSession = { snapshot: { id, scroll: readZoomScroll(null) }, html, contents, pdf: null };
  }

  function reusePdfZoom(top: number, left: number): PdfZoomAnchor | null {
    const id = documentZoomId();
    const pdf = zoomSession?.pdf;
    if (!id || !pdf) return null;
    const now: ZoomSessionSnapshot = { id, scroll: readZoomScroll({ top, left }) };
    if (!sameZoomSession(zoomSession?.snapshot, now)) return null;
    return pdf;
  }

  function commitPdfZoom(anchor: PdfZoomAnchor | null, top: number, left: number) {
    const id = documentZoomId();
    if (!anchor || !id) {
      zoomSession = null;
      return;
    }
    zoomSession = {
      snapshot: { id, scroll: readZoomScroll({ top, left }) },
      html: null,
      contents: null,
      pdf: anchor,
    };
  }

  /** List, tree, or search — including the document that is already open. */
  function onUserOpenDocument() {
    wheelRemainder = 0;
    zoomSession = null;
    setDocZoom(zoomAfterOpen('user', docZoom));
  }

  /** Same document loaded again (iframe refresh). Does not reset zoom. Drops the zoom anchors. */
  function onDocumentContentReload() {
    zoomSession = null;
    setDocZoom(zoomAfterOpen('reload', docZoom));
  }

  function onDocumentWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const step = applyWheelZoom(docZoom, event.deltaY, event.deltaMode, wheelRemainder);
    wheelRemainder = step.remainder;
    if (step.zoom === docZoom) return;
    setDocZoom(step.zoom);
  }

  /** Ctrl/Meta+wheel outside the document must not zoom the shell or the browser. */
  function onBlockedZoomWheel(event: WheelEvent) {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
  }

  function onZoomKey(event: KeyboardEvent): boolean {
    const command = zoomKeyCommand(event);
    if (!command) return false;
    event.preventDefault();
    wheelRemainder = 0;
    setDocZoom(zoomFromKey(docZoom, command));
    return true;
  }

  function onPdfScale(scale: number) {
    const next = clampDocZoom(scale);
    if (next === docZoom) return;
    docZoom = next;
  }

  function endZoomScrub() {
    zoomScrub.pointerId = -1;
    zoomScrub.dragging = false;
    document.body.classList.remove('lhr-zoom-scrubbing');
  }

  function onZoomReadoutPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    if (!(el instanceof HTMLElement)) return;
    e.preventDefault();
    e.stopPropagation();
    zoomScrub.pointerId = e.pointerId;
    zoomScrub.startY = e.clientY;
    zoomScrub.startZoom = docZoom;
    zoomScrub.dragging = false;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer can already be gone */
    }
  }

  function onZoomReadoutPointerMove(e: PointerEvent) {
    if (e.pointerId !== zoomScrub.pointerId) return;
    const next = zoomFromDrag(zoomScrub.startZoom, e.clientY - zoomScrub.startY);
    if (next === null) return;
    if (!zoomScrub.dragging) {
      zoomScrub.dragging = true;
      document.body.classList.add('lhr-zoom-scrubbing');
    }
    e.preventDefault();
    wheelRemainder = 0;
    setDocZoom(next);
  }

  function onZoomReadoutPointerEnd(e: PointerEvent) {
    if (zoomScrub.pointerId === -1 || e.pointerId !== zoomScrub.pointerId) return;
    endZoomScrub();
  }

  function onZoomReadoutDblClick(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    wheelRemainder = 0;
    setDocZoom(zoomFromKey(docZoom, 'reset'));
  }

  let inWebview = $state(false);

  let menuOpen = $state(false);
  let projectMenuEl = $state<HTMLDivElement | null>(null);
  let helpOpen = $state(false);
  let pathMenu = $state<{
    x: number;
    y: number;
    full: string;
    rel: string;
    file: boolean;
    rootId: string;
    relApi: string;
  } | null>(null);
  let projectMenu = $state<{ x: number; y: number; slug: string; name: string } | null>(null);
  let projectActionSlug = $state<string | null>(null);
  let folderDialog = $state(false);
  let folderPath = $state('');
  let settingFolder = $state(false);

  let iframeEl = $state<HTMLIFrameElement | null>(null);
  let indexLineEl = $state<HTMLDivElement | null>(null);
  let syncIndex = $state<(() => void) | null>(null);
  let sideIndexCtl: SideIndexController | null = null;
  let showSyncContents = $state(false);
  /** Gate so contents sync runs only after this open's restore and search scrolls. */
  let tocFollowKey = '';
  let tocFollowGen = 0;
  let tocSearchGen = 0;
  let tocPlan: TocOpenPlan | null = null;
  let tocSearchArm: 'find' | 'page' | 'match' | null = null;
  let tocSearchArmGen = 0;
  let syncPdfOutline: (() => boolean) | null = null;
  let pdfRootEl = $state<HTMLElement | null>(null);
  let heldHtml = $state<DocumentHit | null>(null);
  let iframeCopyCleanup: (() => void) | null = null;
  let listQuery = $state('');
  let listMarks = $state<HTMLElement[]>([]);
  let listIndex = $state(0);
  let listFinding = $state(false);
  let listFindParallel = $state(false);
  let listFindThreads = $state(0);
  let listMatchCount = $state(0);
  let pageQuery = $state('');
  let pageMarks = $state<HTMLElement[]>([]);
  let pageIndex = $state(0);
  let pageFinding = $state(false);
  let pageFindParallel = $state(false);
  let pageFindThreads = $state(0);
  let pageMatchCount = $state(0);
  let pdfListCurrent = $state(0);
  let pdfListTotal = $state(0);
  let pdfPageCurrent = $state(0);
  let pdfPageTotal = $state(0);
  let pdfApi: PdfFindApi | null = null;
  let pageFindInput = $state<HTMLInputElement | null>(null);
  let treeSearchInput = $state<HTMLInputElement | null>(null);
  let searchContext = $state<ContextLength>('medium');
  let searchAllHits = $state(false);
  let htmlListFractions = $state<number[]>([]);
  let htmlPageFractions = $state<number[]>([]);
  let pdfListFractions = $state<number[]>([]);
  let pdfPageFractions = $state<number[]>([]);
  let htmlMetrics = $state<ScrollbarMetrics>(emptyScrollbarMetrics());
  let pdfMetrics = $state<ScrollbarMetrics>(emptyScrollbarMetrics());
  let placeHit: {
    key: string;
    index: number;
    before: string;
    match: string;
    after: string;
    page: number | null;
    /** 0-based index among PDF hits on `page`. Null for other files. */
    pageIndex: number | null;
  } | null = null;

  const SIDEBAR_DEFAULT = 320;
  const SIDEBAR_MIN = 180;
  const SIDEBAR_RIGHT_MIN = 280;
  const SIDEBAR_STORAGE = 'lhr.sidebar_width';
  const HISTORY_STORAGE = 'lhr.search_history';
  const PAGE_HISTORY_STORAGE = 'lhr.page_search_history';
  const SESSION_PROJECT = 'lhr.project.slug';
  const HISTORY_MAX = 25;

  function readLocalWidth(): number {
    try {
      const n = Number.parseInt(localStorage.getItem(SIDEBAR_STORAGE) || '', 10);
      if (Number.isFinite(n) && n >= SIDEBAR_MIN) return n;
    } catch {
      /* ignore */
    }
    return SIDEBAR_DEFAULT;
  }

  let layoutEl = $state<HTMLElement | null>(null);
  let sidebarWidth = $state(readLocalWidth());
  let dragging = $state(false);

  let currentProject = $derived(projects.find((p) => p.slug === currentSlug) ?? null);
  let rootLabel = $derived(currentProject?.name || 'No project');

  function persistSessionProject(slug: string | null) {
    setApiProject(slug);
    try {
      if (slug) sessionStorage.setItem(SESSION_PROJECT, slug);
      else sessionStorage.removeItem(SESSION_PROJECT);
    } catch {
      /* ignore */
    }
  }

  function readSessionProject(): string | null {
    try {
      return sessionStorage.getItem(SESSION_PROJECT);
    } catch {
      return null;
    }
  }

  async function loadProjects() {
    const data = await api.projects();
    projects = data.projects;
    const slugs = new Set(projects.map((p) => p.slug));
    if (currentSlug && slugs.has(currentSlug)) {
      persistSessionProject(currentSlug);
      return;
    }
    const stored = readSessionProject();
    const next = stored && slugs.has(stored) ? stored : data.current_slug;
    currentSlug = next;
    persistSessionProject(currentSlug);
  }

  async function refreshRoots() {
    const data = await api.roots();
    roots = data.roots;
  }

  let searchGen = 0;

  function cacheHistory(storageKey: string, items: SearchHistoryItem[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
    } catch {
      /* ignore */
    }
  }

  function rememberSearch(
    term: string,
    flags: { regex?: boolean; matchCase?: boolean; wholeWord?: boolean } = {},
  ) {
    const t = term.trim();
    if (!t) return;
    const item = {
      term: t,
      regex: Boolean(flags.regex),
      matchCase: Boolean(flags.matchCase),
      wholeWord: Boolean(flags.wholeWord),
    };
    searchHistory = [
      item,
      ...searchHistory.filter((row) => row.term.toLowerCase() !== t.toLowerCase()),
    ].slice(0, HISTORY_MAX);
    cacheHistory(HISTORY_STORAGE, searchHistory);
    void api
      .addHistory('search_history', t, item)
      .then((res) => {
        searchHistory = historyFromUnknown(res.history, searchHistory);
        cacheHistory(HISTORY_STORAGE, searchHistory);
      })
      .catch(() => undefined);
  }

  function rememberPageSearch(
    term: string,
    flags: { regex?: boolean; matchCase?: boolean; wholeWord?: boolean } = {},
  ) {
    const t = term.trim();
    if (!t) return;
    const item = {
      term: t,
      regex: Boolean(flags.regex),
      matchCase: Boolean(flags.matchCase),
      wholeWord: Boolean(flags.wholeWord),
    };
    pageHistory = [
      item,
      ...pageHistory.filter((row) => row.term.toLowerCase() !== t.toLowerCase()),
    ].slice(0, HISTORY_MAX);
    cacheHistory(PAGE_HISTORY_STORAGE, pageHistory);
    void api
      .addHistory('page_search_history', t, item)
      .then((res) => {
        pageHistory = historyFromUnknown(res.history, pageHistory);
        cacheHistory(PAGE_HISTORY_STORAGE, pageHistory);
      })
      .catch(() => undefined);
  }

  function removeSearchHistory(term: string) {
    searchHistory = searchHistory.filter((item) => item.term.toLowerCase() !== term.toLowerCase());
    cacheHistory(HISTORY_STORAGE, searchHistory);
    void api
      .removeHistory('search_history', term)
      .then((res) => {
        searchHistory = historyFromUnknown(res.history, searchHistory);
        cacheHistory(HISTORY_STORAGE, searchHistory);
      })
      .catch(() => undefined);
  }

  function removePageHistory(term: string) {
    pageHistory = pageHistory.filter((item) => item.term.toLowerCase() !== term.toLowerCase());
    cacheHistory(PAGE_HISTORY_STORAGE, pageHistory);
    void api
      .removeHistory('page_search_history', term)
      .then((res) => {
        pageHistory = historyFromUnknown(res.history, pageHistory);
        cacheHistory(PAGE_HISTORY_STORAGE, pageHistory);
      })
      .catch(() => undefined);
  }

  function applySharedSettings(s: Settings) {
    const nextSearch = historyFromUnknown(s.search_history, searchHistory);
    const nextPage = historyFromUnknown(s.page_search_history, pageHistory);
    if (JSON.stringify(nextSearch) !== JSON.stringify(searchHistory)) {
      searchHistory = nextSearch;
      cacheHistory(HISTORY_STORAGE, nextSearch);
    }
    if (JSON.stringify(nextPage) !== JSON.stringify(pageHistory)) {
      pageHistory = nextPage;
      cacheHistory(PAGE_HISTORY_STORAGE, nextPage);
    }
    const panel = readSearchPanel(s);
    if (panel.search_context !== searchContext) searchContext = panel.search_context;
    if (panel.search_all_hits !== searchAllHits) searchAllHits = panel.search_all_hits;
    const bmEpoch = Number(s.bookmarks_epoch || 0);
    if (bmEpoch !== bookmarksEpoch) {
      const first = bookmarksEpoch < 0;
      bookmarksEpoch = bmEpoch;
      if (!first) void loadBookmarks();
    }
    const epoch = Number(s.projects_epoch || 0);
    if (epoch !== projectsEpoch) {
      projectsEpoch = epoch;
      void loadProjects()
        .then(() => refreshRoots())
        .then(() => refreshTree());
    }
  }

  let treeAbort: AbortController | null = null;

  function formatMb(bytes: number | undefined): string {
    const mb = (bytes ?? 0) / (1024 * 1024);
    if (mb < 1) return `${mb.toFixed(1)} MB`;
    return `${Math.round(mb)} MB`;
  }

  function libraryStats(nodes: TreeNode[]): { files: number; bytes: number } {
    let files = 0;
    let bytes = 0;
    const walk = (list: TreeNode[]) => {
      for (const node of list) {
        if (node.kind === 'file') {
          files += 1;
          bytes += node.size || 0;
        } else if (node.children) {
          walk(node.children);
        }
      }
    };
    walk(nodes);
    return { files, bytes };
  }

  function withMatchCount(nodes: TreeNode[], rootId: string, rel: string, count: number): TreeNode[] {
    return nodes.map((node) => {
      if (node.kind === 'file' && node.root_id === rootId && node.rel === rel) {
        return { ...node, ...openFileMatchCount(count, node.capped) };
      }
      if (node.children) return { ...node, children: withMatchCount(node.children, rootId, rel, count) };
      return node;
    });
  }

  function matchCountOf(nodes: TreeNode[], rootId: string, rel: string): number | null {
    for (const node of nodes) {
      if (node.kind === 'file' && node.root_id === rootId && node.rel === rel) {
        return node.match_count || 0;
      }
      if (node.children) {
        const found = matchCountOf(node.children, rootId, rel);
        if (found !== null) return found;
      }
    }
    return null;
  }

  function syncOpenFileMatchCount() {
    if (!selected || !appliedQuery) return;
    const leftFlags = searchFlagKey(treeRegex, treeMatchCase, treeWholeWord);
    let count: number | null = null;
    if (isPdfHit(selected)) {
      if (countedListQuery === appliedQuery && countedListFlags === leftFlags) count = pdfListTotal;
      if (countedPageQuery === appliedQuery && countedPageFlags === leftFlags) count = pdfPageTotal;
    } else {
      if (countedListQuery === appliedQuery && countedListFlags === leftFlags) count = listMarks.length;
      if (countedPageQuery === appliedQuery && countedPageFlags === leftFlags) count = pageMarks.length;
    }
    if (count === null) return;
    const current = matchCountOf(tree, selected.root_id, selected.rel);
    if (current === null || current === count) return;
    tree = withMatchCount(tree, selected.root_id, selected.rel, count);
  }

  function formatPages(count: number, estimated: boolean): string {
    const n = Math.max(1, Math.round(count));
    const word = n === 1 ? 'page' : 'pages';
    return estimated ? `about ${n} ${word}` : `${n} ${word}`;
  }

  const pageNum = new Intl.NumberFormat('en-CA');

  function formatPageLoad(loaded: number, total: number): string {
    const all = pageNum.format(Math.max(0, total));
    if (loaded >= total) return all;
    return `${pageNum.format(Math.max(0, loaded))} / ${all}`;
  }

  function estimatePrintedPages(doc: Document): number {
    const text = (doc.body?.innerText || '').replace(/\s+/g, ' ').trim();
    if (!text) return 1;
    // A single-spaced US Letter page holds about 3,000 characters.
    return Math.max(1, Math.ceil(text.length / 3000));
  }

  async function refreshTree() {
    const q = query.trim();
    const flags = searchFlagKey(treeRegex, treeMatchCase, treeWholeWord);
    const gen = ++searchGen;
    treeAbort?.abort();
    treeAbort = new AbortController();
    const signal = treeAbort.signal;
    searching = Boolean(q);
    if (q) {
      appliedQuery = q;
      appliedFlags = flags;
      fileCount = 0;
      tree = [];
      truncated = false;
      searchWorkers = [];
    } else {
      searchWorkers = [];
    }
    try {
      if (!q) {
        const data = await api.tree();
        if (gen !== searchGen) return;
        appliedQuery = '';
        appliedFlags = '';
        tree = data.tree;
        fileCount = data.file_count;
        truncated = data.truncated;
        return;
      }
      const data = await api.treeStream(
        q,
        (n, nextTree, workers) => {
          if (gen !== searchGen) return;
          fileCount = n;
          if (nextTree) {
            tree = nextTree;
            syncOpenFileMatchCount();
          }
          if (workers) {
            searchWorkers = [...workers].sort((a, b) => b.size - a.size || a.slot - b.slot);
          }
        },
        signal,
        { regex: treeRegex, matchCase: treeMatchCase, wholeWord: treeWholeWord },
      );
      if (gen !== searchGen) return;
      tree = data.tree;
      syncOpenFileMatchCount();
      fileCount = data.file_count;
      truncated = data.truncated;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (gen === searchGen) error = err instanceof Error ? err.message : String(err);
    } finally {
      if (gen === searchGen) {
        searching = false;
        searchWorkers = [];
      }
    }
  }

  async function boot() {
    loading = true;
    error = null;
    try {
      const health = await api.health();
      version = health.version;
      const settings = await api.settings();
      if (typeof settings.sidebar_width === 'number') {
        sidebarWidth = clampSidebar(settings.sidebar_width);
        try {
          localStorage.setItem(SIDEBAR_STORAGE, String(sidebarWidth));
        } catch {
          /* ignore */
        }
      }
      let cachedSearch: SearchHistoryItem[] = [];
      let cachedPage: SearchHistoryItem[] = [];
      try {
        cachedSearch = historyFromUnknown(JSON.parse(localStorage.getItem(HISTORY_STORAGE) || '[]'));
      } catch {
        cachedSearch = [];
      }
      try {
        cachedPage = historyFromUnknown(JSON.parse(localStorage.getItem(PAGE_HISTORY_STORAGE) || '[]'));
      } catch {
        cachedPage = [];
      }
      if (Array.isArray(settings.search_history) && settings.search_history.length) {
        searchHistory = historyFromUnknown(settings.search_history, cachedSearch);
      } else {
        searchHistory = cachedSearch;
      }
      if (Array.isArray(settings.page_search_history) && settings.page_search_history.length) {
        pageHistory = historyFromUnknown(settings.page_search_history, cachedPage);
      } else {
        pageHistory = cachedPage;
      }
      const panel = readSearchPanel(settings);
      searchContext = panel.search_context;
      searchAllHits = panel.search_all_hits;
      projectsEpoch = Number(settings.projects_epoch || 0);
      await loadProjects();
      await refreshRoots();
      await refreshTree();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
    }
  }

  function folderLabel(path: string): string {
    const parts = path.replace(/[/\\]+$/, '').split(/[/\\]/).filter(Boolean);
    if (parts.length >= 2) return parts.slice(-2).join('\\');
    return parts[0] || path;
  }

  function openFolderDialog() {
    menuOpen = false;
    folderPath = '';
    folderDialog = true;
    error = null;
  }

  async function applyRootFolder() {
    const path = folderPath.trim();
    if (!path) return;
    settingFolder = true;
    error = null;
    try {
      if (!currentSlug) {
        const created = await api.createProject('Default');
        currentSlug = created.slug;
        persistSessionProject(currentSlug);
      }
      await api.addRoot(path);
      folderDialog = false;
      await loadProjects();
      await refreshRoots();
      await refreshTree();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      settingFolder = false;
    }
  }

  async function selectProject(slug: string) {
    menuOpen = false;
    error = null;
    const switching = slug !== currentSlug;
    try {
      persistSessionProject(slug);
      currentSlug = slug;
      const proj = await api.selectProject(slug);
      currentSlug = proj.slug;
      persistSessionProject(currentSlug);
      await loadProjects();
      await refreshRoots();
      if (switching) clearSearch();
      else await refreshTree();
      const last = proj.last_document;
      if (last) {
        await openDoc({
          root_id: last.root_id,
          root_path: (proj.folders || []).find((f) => f.id === last.root_id)?.path || '',
          rel: last.rel,
          name: last.rel.split('/').pop() || last.rel,
          size: 0,
          mtime: 0,
        });
      } else {
        dropOpenDocument();
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function createNamedProject() {
    const name = projectNameDraft.trim();
    if (!name) return;
    error = null;
    const folder = projectFolderDraft.trim();
    try {
      const proj = await api.createProject(name, folder || undefined);
      projectDialog = null;
      projectNameDraft = '';
      projectFolderDraft = '';
      menuOpen = false;
      await selectProject(proj.slug);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function renameCurrentProject() {
    const name = projectNameDraft.trim();
    const slug = projectActionSlug || currentSlug;
    if (!name || !slug) return;
    error = null;
    try {
      await api.renameProject(slug, name);
      projectDialog = null;
      projectNameDraft = '';
      projectActionSlug = null;
      await loadProjects();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function deleteNamedProject(slug: string) {
    projectMenu = null;
    error = null;
    try {
      await api.deleteProject(slug);
      menuOpen = false;
      if (slug === currentSlug) dropOpenDocument();
      await loadProjects();
      await refreshRoots();
      await refreshTree();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  function openProjectContextMenu(event: MouseEvent, proj: Project) {
    event.preventDefault();
    event.stopPropagation();
    pathMenu = null;
    projectMenu = { x: event.clientX, y: event.clientY, slug: proj.slug, name: proj.name };
  }

  async function toggleFolder(id: string, enabled: boolean) {
    if (!currentSlug) return;
    error = null;
    try {
      await api.setFolderEnabled(currentSlug, id, enabled);
      await loadProjects();
      await refreshRoots();
      await refreshTree();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  async function removeFolder(id: string) {
    if (!currentSlug) return;
    error = null;
    try {
      await api.removeRoot(id);
      if (selected?.root_id === id) dropOpenDocument();
      await loadProjects();
      await refreshRoots();
      await refreshTree();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  // ---------------------------------------------------------------- bookmarks

  let sideTab = $state<'documents' | 'bookmarks'>('documents');
  let bookmarks = $state<Bookmark[]>([]);
  let bookmarkTags = $state<string[]>([]);
  let recentReading = $state<ReadingPositionRow[]>([]);
  let bookmarkTagFilter = $state<string[]>([]);
  let bookmarksEpoch = -1;
  let bookmarksReadOnly = $state(false);
  let bookmarkView = $state<BookmarkView>({ tree: false, open_tags: [] });
  let bookmarkViewDirty = false;
  let viewSaveGen = 0;
  let viewSaveTimer: ReturnType<typeof setTimeout> | undefined;
  const bookmarkViewMigrated = new Set<string>();
  let bookmarkNotice = $state<string | null>(null);
  let bookmarkNoticeTimer: ReturnType<typeof setTimeout> | undefined;
  type EditorState = {
    mode: 'new' | 'edit';
    id?: string;
    slug: string;
    root_id: string;
    rel: string;
    kind: BookmarkKind;
    anchor: Anchor | null;
    quote: string;
    label: string;
    note: string;
    tags: string[];
  };
  let bookmarkEditor = $state<EditorState | null>(null);
  let bookmarkError = $state<string | null>(null);
  let selectionButton = $state<{ x: number; y: number; range: Range } | null>(null);
  let docMenu = $state<{ x: number; y: number; text: string; image: HTMLImageElement | null; range: Range | null } | null>(null);
  /** Bookmark to show once its document has loaded (instead of the saved reading position). */
  let pendingBookmarkNav: Bookmark | null = null;
  let highlightStatusTimer: ReturnType<typeof setTimeout> | undefined;
  let pdfScrollCleanup: (() => void) | null = null;

  type ReadingState = {
    slug: string;
    key: string;
    root_id: string;
    rel: string;
    pos: ReadingPosition | null;
    dirty: boolean;
    ready: boolean;
  };
  let readingState: ReadingState | null = null;
  let readingTimer: ReturnType<typeof setTimeout> | undefined;
  const POSITION_SAVE_DELAY_MS = 2000;

  function showBookmarkNotice(text: string) {
    bookmarkNotice = text;
    clearTimeout(bookmarkNoticeTimer);
    bookmarkNoticeTimer = setTimeout(() => (bookmarkNotice = null), 5000);
  }

  function viewFromServer(slug: string, server: BookmarkView): BookmarkView {
    if (bookmarkViewMigrated.has(slug)) return server;
    bookmarkViewMigrated.add(slug);
    let local: BookmarkTreePrefs | null = null;
    try {
      const st = window.localStorage;
      const key = bookmarkTreeStorageKey(slug);
      if (st.getItem(key) != null) {
        local = loadBookmarkTreePrefs(st, slug);
        st.removeItem(key);
      }
    } catch {
      local = null;
    }
    const migrated = migrateBookmarkView(server, local);
    if (migrated.write && !bookmarksReadOnly) {
      bookmarkViewDirty = true;
      const gen = ++viewSaveGen;
      void bookmarksApi
        .saveView(slug, migrated.view)
        .catch(() => undefined)
        .finally(() => {
          if (gen === viewSaveGen) bookmarkViewDirty = false;
        });
    }
    return migrated.view;
  }

  function scheduleBookmarkViewSave() {
    const slug = currentSlug;
    if (!slug || bookmarksReadOnly) return;
    const gen = ++viewSaveGen;
    bookmarkViewDirty = true;
    clearTimeout(viewSaveTimer);
    viewSaveTimer = setTimeout(() => {
      const view = { tree: bookmarkView.tree, open_tags: [...bookmarkView.open_tags] };
      void bookmarksApi
        .saveView(slug, view)
        .catch(() => undefined)
        .finally(() => {
          if (gen === viewSaveGen) bookmarkViewDirty = false;
        });
    }, 250);
  }

  function setBookmarkTree(on: boolean) {
    if (bookmarksReadOnly) return;
    bookmarkView = { ...bookmarkView, tree: on };
    scheduleBookmarkViewSave();
  }

  function toggleBookmarkFolder(key: string) {
    const open = bookmarkView.open_tags.includes(key)
      ? bookmarkView.open_tags.filter((k) => k !== key)
      : [...bookmarkView.open_tags, key];
    bookmarkView = { ...bookmarkView, open_tags: open };
    if (!bookmarksReadOnly) scheduleBookmarkViewSave();
  }

  async function loadBookmarks() {
    const slug = currentSlug;
    if (!slug) {
      bookmarks = [];
      bookmarkTags = [];
      bookmarksReadOnly = false;
      bookmarkView = { tree: false, open_tags: [] };
      return;
    }
    try {
      const res = await bookmarksApi.list(slug);
      if (slug !== currentSlug) return;
      bookmarks = res.bookmarks;
      bookmarkTags = res.tags;
      bookmarkTagFilter = bookmarkTagFilter.filter((t) => res.tags.includes(t));
      bookmarksReadOnly = res.read_only === true;
      if (!bookmarkViewDirty) bookmarkView = viewFromServer(slug, normalizeBookmarkView(res.view));
      repaintOpenHighlights();
    } catch {
      /* the panel keeps what it had */
    }
  }

  async function loadRecent() {
    const slug = currentSlug;
    if (!slug) {
      recentReading = [];
      return;
    }
    try {
      const res = await bookmarksApi.recent(slug, 10);
      if (slug === currentSlug) recentReading = res.positions;
    } catch {
      /* ignore */
    }
  }

  function hitFromRef(rootId: string, rel: string, info: { root_path: string; size: number; mtime: number }): DocumentHit {
    const parts = rel.split('/');
    return {
      root_id: rootId,
      root_path: info.root_path,
      rel,
      name: parts[parts.length - 1] || rel,
      size: info.size,
      mtime: info.mtime,
    };
  }

  function docMtime(): number | null {
    return selected?.mtime ? selected.mtime : null;
  }

  function pdfParts(): { scroller: HTMLElement; host: HTMLElement } | null {
    const host = pdfRootEl;
    const scroller = host?.parentElement;
    return host && scroller ? { host, scroller } : null;
  }

  function isSelectedLoaded(): boolean {
    return Boolean(selected) && loadedKey === docKey(selected) && openingKey !== docKey(selected);
  }

  // ---- reading positions: saved 2 s after scrolling stops, and on switch / close

  function startReading(doc: DocumentHit) {
    flushReading(false);
    readingState = currentSlug
      ? { slug: currentSlug, key: docKey(doc), root_id: doc.root_id, rel: doc.rel, pos: null, dirty: false, ready: false }
      : null;
  }

  function currentReadingPosition(): ReadingPosition | null {
    if (!selected || !readingState || readingState.key !== docKey(selected)) return null;
    if (isPdfHit(selected)) {
      const p = pdfParts();
      return p ? pdfReadingPosition(p.scroller, p.host) : null;
    }
    const doc = iframeDoc();
    if (!doc) return null;
    return captureHtmlReading(doc, docMtime(), selected.size ?? null);
  }

  function noteReadingScroll() {
    if (!readingState?.ready) return;
    const pos = currentReadingPosition();
    if (!pos) return;
    readingState.pos = pos;
    readingState.dirty = true;
    clearTimeout(readingTimer);
    readingTimer = setTimeout(() => flushReading(false), POSITION_SAVE_DELAY_MS);
  }

  function flushReading(closing: boolean) {
    clearTimeout(readingTimer);
    const s = readingState;
    if (!s?.dirty || !s.pos) return;
    if (bookmarksReadOnly && s.slug === currentSlug) {
      s.dirty = false;
      return;
    }
    s.dirty = false;
    void bookmarksApi
      .savePosition(s.slug, s.root_id, s.rel, s.pos, closing)
      .then(() => {
        if (!closing) void loadRecent();
      })
      .catch(() => undefined);
  }

  /** After a document loads: go to a pending bookmark, or resume the saved position. */
  async function resumeReading(kind: 'html' | 'pdf') {
    const doc = selected;
    const state = readingState;
    if (!doc || !state || state.key !== docKey(doc)) return;
    const nav = pendingBookmarkNav && docKey(pendingBookmarkNav) === state.key ? pendingBookmarkNav : null;
    pendingBookmarkNav = null;
    if (nav) {
      goToBookmarkInOpenDoc(nav);
    } else {
      try {
        const res = await bookmarksApi.position(state.slug, doc.root_id, doc.rel);
        if (readingState !== state || !selected || docKey(selected) !== state.key) return;
        const pos = res.position;
        if (pos) {
          if (kind === 'pdf') {
            const p = pdfParts();
            if (p) restorePdfPosition(p.scroller, p.host, pos);
          } else {
            const fdoc = iframeDoc();
            if (fdoc) restoreHtmlReading(fdoc, pos, docMtime());
          }
        }
      } catch {
        /* start at the top */
      }
    }
    if (readingState === state) state.ready = true;
    completeTocStep(state.key, 'restore');
  }

  // ---- highlights and statuses for the open document

  function openDocBookmarks(): Bookmark[] {
    if (!selected) return [];
    return bookmarks.filter((b) => b.root_id === selected!.root_id && b.rel === selected!.rel);
  }

  function highlightTargets(): HighlightTarget[] {
    return openDocBookmarks().map((b) => ({
      id: b.id,
      kind: b.kind,
      status: b.stored_status ?? b.status,
      anchor: b.anchor,
    }));
  }

  function repaintOpenHighlights(): HighlightResult[] {
    if (!selected || isPdfHit(selected)) return [];
    const doc = iframeDoc();
    if (!doc || iframeEl?.dataset.readyKey !== docKey(selected)) return [];
    try {
      return refreshHighlights(doc, highlightTargets(), docMtime());
    } catch {
      return [];
    }
  }

  /** Stored status follows what was found, but only downgrades from exact (Confirm upgrades). */
  function syncExactAnchors(found: HighlightResult[]) {
    const slug = currentSlug;
    if (!slug || bookmarksReadOnly || !selected) return;
    const mtime = docMtime();
    const updates: { id: string; anchor: Anchor }[] = [];
    for (const r of found) {
      const b = bookmarks.find((x) => x.id === r.id);
      if (!b) continue;
      const liveSize = b.doc?.size;
      const size = liveSize == null ? (selected.size ?? null) : liveSize;
      const next = anchorAfterExactRefind(b.anchor, r.resolution, mtime, size);
      if (!next) continue;
      updates.push({ id: b.id, anchor: next });
    }
    if (!updates.length) return;
    bookmarks = bookmarks.map((b) => {
      const hit = updates.find((u) => u.id === b.id);
      return hit ? { ...b, anchor: hit.anchor } : b;
    });
    for (const u of updates) void bookmarksApi.update(slug, u.id, { anchor: u.anchor }).catch(() => undefined);
  }

  function syncStatuses(found: { id: string; status: BookmarkStatus }[]) {
    const slug = currentSlug;
    if (!slug || bookmarksReadOnly) return;
    for (const f of found) {
      const b = bookmarks.find((x) => x.id === f.id);
      if (!b) continue;
      const stored = b.stored_status ?? b.status;
      const next = nextStoredStatus(stored, f.status);
      if (next !== stored) void bookmarksApi.update(slug, b.id, { status: next }).catch(() => undefined);
    }
  }

  /** Check statuses once the page has settled, so script-built pages are not downgraded too early. */
  function scheduleStatusCheck() {
    clearTimeout(highlightStatusTimer);
    const key = docKey(selected);
    highlightStatusTimer = setTimeout(() => {
      if (!selected || docKey(selected) !== key) return;
      if (isPdfHit(selected)) {
        const p = pdfParts();
        if (!p) return;
        syncStatuses(openDocBookmarks().map((b) => ({ id: b.id, status: resolveInPdf(p.host, b.anchor, docMtime()).status })));
        return;
      }
      const results = repaintOpenHighlights();
      syncStatuses(results.map((r) => ({ id: r.id, status: r.resolution.status })));
      syncExactAnchors(results);
    }, 1500);
  }

  // ---- go to a bookmark

  function goToBookmarkInOpenDoc(b: Bookmark) {
    if (!selected) return;
    if (isPdfHit(selected)) {
      const p = pdfParts();
      if (p) restorePdfPosition(p.scroller, p.host, b.anchor);
      return;
    }
    const doc = iframeDoc();
    if (!doc) return;
    scrollToResolution(doc, resolveInDocument(doc, b.kind, b.anchor, docMtime()));
  }

  function openBookmark(b: Bookmark) {
    if (b.status === 'missing' || !b.doc?.exists) {
      showBookmarkNotice('That document is missing. The bookmark is kept until you delete it.');
      return;
    }
    const hit = hitFromRef(b.root_id, b.rel, b.doc);
    if (selected && docKey(selected) === docKey(hit) && isSelectedLoaded()) {
      goToBookmarkInOpenDoc(b);
      return;
    }
    pendingBookmarkNav = b;
    void openDoc(hit);
  }

  function openRecent(p: ReadingPositionRow) {
    const hit = hitFromRef(p.root_id, p.rel, p.doc);
    if (selected && docKey(selected) === docKey(hit)) return;
    pendingBookmarkNav = null;
    void openDoc(hit);
  }

  // ---- create / edit

  function frameSelectionRange(doc: Document): Range | null {
    const sel = doc.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!range.toString().trim()) return null;
    const body = doc.body;
    if (body && !body.contains(range.commonAncestorContainer)) return null;
    return range.cloneRange();
  }

  function defaultLabel(kind: BookmarkKind, anchor: Anchor, doc: DocumentHit): string {
    if (kind === 'passage' && anchor.quote) {
      return anchor.quote.length > 60 ? `${anchor.quote.slice(0, 60).trimEnd()}…` : anchor.quote;
    }
    return anchor.heading_text || (anchor.page ? `${doc.name} · page ${anchor.page}` : doc.name);
  }

  /** Ctrl+D, the toolbar button, the context menu and the selection button all come here. */
  function openBookmarkEditor(fromRange: Range | null = null) {
    if (bookmarksReadOnly) {
      showBookmarkNotice(BOOKMARKS_READ_ONLY_NOTICE);
      return;
    }
    if (bookmarkEditor) return;
    const doc = selected;
    const slug = currentSlug;
    if (!doc || !slug) return;
    selectionButton = null;
    let anchor: Anchor | null = null;
    let kind: BookmarkKind = 'spot';
    if (isPdfHit(doc)) {
      const p = pdfParts();
      if (!p) return;
      const sel = window.getSelection();
      const text = sel && !sel.isCollapsed && sel.rangeCount && p.host.contains(sel.getRangeAt(0).commonAncestorContainer) ? sel.toString() : '';
      anchor = pdfAnchor(p.scroller, p.host, text, docMtime());
      kind = anchor.quote ? 'passage' : 'spot';
    } else {
      const fdoc = iframeDoc();
      if (!fdoc) return;
      const range = fromRange ?? frameSelectionRange(fdoc);
      if (range) {
        anchor = anchorFromRange(fdoc, range, docMtime());
        if (anchor) kind = 'passage';
      }
      if (!anchor) anchor = anchorFromViewport(fdoc, docMtime());
    }
    bookmarkError = null;
    bookmarkEditor = {
      mode: 'new',
      slug,
      root_id: doc.root_id,
      rel: doc.rel,
      kind,
      anchor,
      quote: kind === 'passage' ? anchor.quote : '',
      label: defaultLabel(kind, anchor, doc),
      note: '',
      tags: [],
    };
  }

  function editBookmark(b: Bookmark) {
    if (bookmarksReadOnly) {
      showBookmarkNotice(BOOKMARKS_READ_ONLY_NOTICE);
      return;
    }
    if (!currentSlug) return;
    bookmarkError = null;
    bookmarkEditor = {
      mode: 'edit',
      id: b.id,
      slug: currentSlug,
      root_id: b.root_id,
      rel: b.rel,
      kind: b.kind,
      anchor: null,
      quote: b.kind === 'passage' ? b.anchor.quote : '',
      label: b.label,
      note: b.note,
      tags: [...b.tags],
    };
  }

  async function saveBookmarkEditor(value: { label: string; note: string; tags: string[] }) {
    const ed = bookmarkEditor;
    if (!ed) return;
    try {
      if (ed.mode === 'new' && ed.anchor) {
        await bookmarksApi.create(ed.slug, {
          root_id: ed.root_id,
          rel: ed.rel,
          kind: ed.kind,
          label: value.label,
          note: value.note,
          tags: value.tags,
          anchor: ed.anchor,
        });
        showBookmarkNotice('Bookmark saved.');
      } else if (ed.id) {
        await bookmarksApi.update(ed.slug, ed.id, value);
      }
      bookmarkEditor = null;
      await loadBookmarks();
    } catch (err) {
      bookmarkError = err instanceof Error ? err.message : String(err);
    }
  }

  async function deleteBookmark(b: { id: string; label: string }) {
    const slug = currentSlug;
    if (!slug || bookmarksReadOnly) {
      if (bookmarksReadOnly) showBookmarkNotice(BOOKMARKS_READ_ONLY_NOTICE);
      return;
    }
    if (!window.confirm(`Delete the bookmark “${b.label}”?`)) return;
    try {
      await bookmarksApi.remove(slug, b.id);
      if (bookmarkEditor?.id === b.id) bookmarkEditor = null;
      await loadBookmarks();
    } catch (err) {
      showBookmarkNotice(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Confirm an approximate/changed bookmark: re-anchor to what is shown now and mark it exact.
   * Selected text becomes the passage; a found quote is kept; otherwise it becomes a spot here.
   */
  async function confirmBookmark(b: Bookmark) {
    const slug = currentSlug;
    if (!slug || bookmarksReadOnly) {
      if (bookmarksReadOnly) showBookmarkNotice(BOOKMARKS_READ_ONLY_NOTICE);
      return;
    }
    if (!selected || docKey(selected) !== docKey(b) || !isSelectedLoaded()) {
      openBookmark(b);
      showBookmarkNotice('Opened the best match. Check the place (select the passage if you like), then press Confirm again.');
      return;
    }
    let anchor: Anchor | null = null;
    let kind: BookmarkKind = b.kind;
    if (isPdfHit(selected)) {
      const p = pdfParts();
      if (!p) return;
      anchor = pdfAnchor(p.scroller, p.host, b.anchor.quote, docMtime());
    } else {
      const doc = iframeDoc();
      if (!doc) return;
      const range = frameSelectionRange(doc);
      if (range) {
        anchor = anchorFromRange(doc, range, docMtime());
        kind = 'passage';
      }
      if (!anchor) {
        const res = resolveInDocument(doc, b.kind, b.anchor, docMtime());
        if (res.method === 'quote' && res.range) anchor = anchorFromRange(doc, res.range, docMtime());
      }
      if (!anchor) {
        anchor = anchorFromViewport(doc, docMtime());
        kind = 'spot';
      }
    }
    try {
      await bookmarksApi.update(slug, b.id, { anchor, kind, status: 'exact' });
      await loadBookmarks();
      showBookmarkNotice(kind === 'passage' ? 'Confirmed. The passage is highlighted again.' : 'Confirmed at the place shown now.');
    } catch (err) {
      showBookmarkNotice(err instanceof Error ? err.message : String(err));
    }
  }

  function toggleBookmarkTag(tag: string) {
    bookmarkTagFilter = bookmarkTagFilter.includes(tag)
      ? bookmarkTagFilter.filter((t) => t !== tag)
      : [...bookmarkTagFilter, tag];
  }

  /** Floating “Bookmark this” button over a text selection in the document. */
  function updateSelectionButton(doc: Document) {
    if (bookmarksReadOnly) {
      selectionButton = null;
      return;
    }
    const frame = iframeEl;
    const range = frameSelectionRange(doc);
    if (!frame || !range) {
      selectionButton = null;
      return;
    }
    const rects = range.getClientRects();
    const last = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    const x = Math.min(box.right - 130, Math.max(box.left + 4, box.left + last.right - 40));
    const y = Math.min(box.bottom - 34, Math.max(box.top + 4, box.top + last.bottom + 6));
    selectionButton = { x, y, range };
  }

  function attachPdfReading(root: HTMLElement) {
    pdfScrollCleanup?.();
    const scroller = root.parentElement;
    if (!scroller) return;
    const onScroll = () => noteReadingScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    pdfScrollCleanup = () => scroller.removeEventListener('scroll', onScroll);
  }

  $effect(() => {
    const slug = currentSlug;
    untrack(() => {
      flushReading(false);
      bookmarkTagFilter = [];
      clearTimeout(viewSaveTimer);
      bookmarkViewDirty = false;
      viewSaveGen += 1;
      if (!slug) {
        bookmarks = [];
        bookmarkTags = [];
        recentReading = [];
        bookmarksReadOnly = false;
        bookmarkView = { tree: false, open_tags: [] };
        return;
      }
      void loadBookmarks();
      void loadRecent();
    });
  });

  function focusTreeSearch() {
    treeSearchInput?.focus();
    treeSearchInput?.select();
  }

  function setSearchContext(next: ContextLength) {
    searchContext = next;
    persistSearchPanel({ search_context: next, search_all_hits: searchAllHits }, (body) => {
      void api.patchSettings(body).catch(() => undefined);
    });
  }

  function setSearchAllHits(next: boolean) {
    searchAllHits = next;
    persistSearchPanel({ search_context: searchContext, search_all_hits: next }, (body) => {
      void api.patchSettings(body).catch(() => undefined);
    });
  }

  function startTocFollow(key: string, opts: { restore: boolean; search: boolean }) {
    tocFollowGen += 1;
    tocSearchGen += 1;
    tocFollowKey = key;
    tocPlan = tocOpenPlan(opts);
    tocSearchArm = null;
    if (tocOpenReady(tocPlan)) scheduleTocFollow(key, tocFollowGen);
  }

  function cancelTocFollow() {
    tocFollowGen += 1;
    tocSearchGen += 1;
    tocFollowKey = '';
    tocPlan = null;
    tocSearchArm = null;
  }

  function completeTocStep(key: string, step: 'restore' | 'search') {
    if (key !== tocFollowKey || !tocPlan) return;
    if (step === 'restore' && tocPlan.restoreDone) return;
    if (step === 'search' && tocPlan.searchDone) return;
    tocPlan = tocOpenMark(tocPlan, step);
    if (tocOpenReady(tocPlan)) scheduleTocFollow(key, tocFollowGen);
  }

  /** Search scroll for this open finished, or this open never asked for one. */
  function finishTocSearch(gen: number) {
    if (gen !== tocSearchGen || !tocFollowKey) return;
    completeTocStep(tocFollowKey, 'search');
  }

  function armTocSearch(kind: 'find' | 'page' | 'match') {
    if (!tocPlan || tocPlan.searchDone || !tocFollowKey) return;
    tocSearchArm = kind;
    tocSearchArmGen = tocSearchGen;
  }

  function onPdfSearchLanded(kind: PdfSearchLand) {
    if (!tocSearchArm || tocSearchArmGen !== tocSearchGen) return;
    if (tocSearchArm === 'find' && kind !== 'find') return;
    if (tocSearchArm === 'page' && kind !== 'page') return;
    // 'match' is the selected hit. 'page' is the fallback that only shows that page.
    if (tocSearchArm === 'match' && kind === 'find') return;
    const gen = tocSearchArmGen;
    tocSearchArm = null;
    finishTocSearch(gen);
  }

  function onPdfContentsSync(sync: (() => boolean) | null) {
    syncPdfOutline = sync;
  }

  function onPdfOutlineReady() {
    if (!selected || docKey(selected) !== tocFollowKey || !tocOpenReady(tocPlan)) return;
    applyTocFollow(tocFollowKey, tocFollowGen, 0);
  }

  function scheduleTocFollow(key: string, gen: number) {
    // Two frames: the document scrollTop from restore or scrollIntoView is in.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => applyTocFollow(key, gen, 0));
    });
  }

  /**
   * Move only the contents scroller so the heading at the landed scroll position
   * is visible. Retries while the HTML index or PDF page boxes are still mounting.
   */
  function applyTocFollow(key: string, gen: number, attempt: number) {
    if (gen !== tocFollowGen || key !== tocFollowKey || !tocOpenReady(tocPlan)) return;
    if (selected && isPdfHit(selected) && docKey(selected) === key) {
      const sync = syncPdfOutline;
      if (!sync) {
        if (attempt < 12) requestAnimationFrame(() => applyTocFollow(key, gen, attempt + 1));
        return;
      }
      if (!sync() && attempt < 12) requestAnimationFrame(() => applyTocFollow(key, gen, attempt + 1));
      return;
    }
    const snap = sideIndexCtl?.readingToc() ?? null;
    if (!snap) {
      if (attempt < 12) requestAnimationFrame(() => applyTocFollow(key, gen, attempt + 1));
      return;
    }
    if (!snap.container || snap.entries.length === 0) return;
    const id = activeTocId(snap.entries, snap.position);
    if (!id) return;
    const item = snap.entries.find((entry) => entry.id === id)?.item;
    if (!item?.isConnected) return;
    scrollIntoContainer(snap.container, item);
  }

  function pdfJump(pending: NonNullable<typeof placeHit>): PdfMatchJump | null {
    if (pending.page == null || pending.pageIndex == null) return null;
    if (!(listQuery || '').trim()) return null;
    return { page: pending.page, pageIndex: pending.pageIndex };
  }

  function finishPlaceHit() {
    const pending = placeHit;
    if (!pending || !selected || docKey(selected) !== pending.key) return;
    if (isPdfHit(selected)) {
      const jump = pdfJump(pending);
      placeHit = null;
      if (jump) scheduleDocFind(true, 'list', jump);
      else if (pending.page) pdfApi?.showPage(pending.page);
      return;
    }
    const doc = iframeDoc();
    if (!doc) return;
    const marks = listMarks;
    const hit = { before: pending.before, match: pending.match, after: pending.after };
    const wrapped = marks.length ? ((pending.index % marks.length) + marks.length) % marks.length : -1;
    let around: ReturnType<typeof markContextFromElement> | null = null;
    if (wrapped >= 0 && marks[wrapped]) {
      try {
        around = markContextFromElement(marks[wrapped]);
      } catch {
        around = null;
      }
    }
    let text = '';
    try {
      text = buildTextIndex(doc.body ?? doc.documentElement).text;
    } catch {
      text = '';
    }
    const plan = locateHit({
      isPdf: false,
      page: pending.page,
      index: pending.index,
      hit,
      markAtIndex: around,
      documentText: text,
    });
    if (plan.method === 'quote') {
      const res = fallbackResolution(doc, hit);
      scrollToResolution(doc, res);
      const owner = markIndexForRange(marks, res.range);
      if (owner >= 0) listIndex = reveal(marks, owner, 'list', false);
      else for (const mark of marks) mark.classList.remove('lhr-find-list-current');
    }
    placeHit = null;
  }

  function openAtHit(file: FileRef, hit: HitSnippet) {
    const key = `${file.root_id}:${file.rel}`;
    placeHit = {
      key,
      index: hit.index,
      before: hit.before,
      match: hit.match,
      after: hit.after,
      page: typeof hit.page === 'number' ? hit.page : null,
      pageIndex: typeof hit.page_index === 'number' && Number.isInteger(hit.page_index) ? hit.page_index : null,
    };
    listQuery = appliedQuery || query.trim();
    const doc: DocumentHit = {
      root_id: file.root_id,
      root_path: file.root_path,
      rel: file.rel,
      name: file.name,
      size: file.size ?? 0,
      mtime: file.mtime ?? 0,
    };
    const same = Boolean(selected) && docKey(selected) === key && (loadedKey === key || openingKey === key);
    if (!same) {
      void openDoc(doc);
      return;
    }
    // Already open: no reading-position restore. Wait for the hit scroll only.
    startTocFollow(key, { restore: false, search: true });
    if (isPdfHit(doc)) {
      // Still loading: keep placeHit so onPdfReady starts the one search that selects it.
      if (openingKey === key && loadedKey !== key) return;
      const jump = placeHit ? pdfJump(placeHit) : null;
      placeHit = null;
      if (jump) {
        scheduleDocFind(true, 'list', jump);
        return;
      }
      if (typeof hit.page === 'number' && pdfApi) {
        pdfApi.showPage(hit.page);
        armTocSearch('page');
        return;
      }
      finishTocSearch(tocSearchGen);
      return;
    }
    const flags = searchFlagKey(treeRegex, treeMatchCase, treeWholeWord);
    if (listMarks.length && !listFinding && countedListQuery === listQuery.trim() && countedListFlags === flags) {
      const searchGen = tocSearchGen;
      listIndex = reveal(listMarks, placeHit.index, 'list', true);
      finishPlaceHit();
      finishTocSearch(searchGen);
      return;
    }
    scheduleDocFind(true, 'list');
  }

  function dropOpenDocument() {
    cancelTocFollow();
    selected = null;
    loadedKey = null;
    openingKey = null;
    pdfListCurrent = 0;
    pdfListTotal = 0;
    pdfPageCurrent = 0;
    pdfPageTotal = 0;
    pdfListFractions = [];
    pdfPageFractions = [];
    htmlListFractions = [];
    htmlPageFractions = [];
    pdfMetrics = emptyScrollbarMetrics();
    htmlMetrics = emptyScrollbarMetrics();
    pageMarks = [];
    listMarks = [];
    listMatchCount = 0;
    pageMatchCount = 0;
    pageIndex = 0;
    listIndex = 0;
  }

  async function openDoc(doc: DocumentHit) {
    const key = docKey(doc);
    const same =
      Boolean(selected) && docKey(selected) === key && (loadedKey === key || openingKey === key);
    // Clicking the open file again still counts as a user open: zoom returns to 100%.
    // A refresh of that file (onIframeLoad) uses zoomAfterOpen('reload') and keeps it.
    if (same) {
      onUserOpenDocument();
      return;
    }
    const fromHit = Boolean(placeHit && placeHit.key === key);
    startTocFollow(key, {
      restore: !fromHit,
      search: fromHit || Boolean(listQuery.trim()),
    });
    startReading(doc);
    selectionButton = null;
    clearTimeout(highlightStatusTimer);
    pdfScrollCleanup?.();
    pdfScrollCleanup = null;
    openingKey = key;
    pageSummary = '';
    syncIndex = null;
    showSyncContents = false;
    const fromHtml = selected && !isPdfHit(selected);
    if (isPdfHit(doc) && fromHtml) heldHtml = selected;
    else if (!isPdfHit(doc)) heldHtml = null;
    selected = doc;
    pdfRootEl = null;
    pdfListCurrent = 0;
    pdfListTotal = 0;
    pdfPageCurrent = 0;
    pdfPageTotal = 0;
    pdfListFractions = [];
    pdfPageFractions = [];
    htmlListFractions = [];
    htmlPageFractions = [];
    pdfMetrics = emptyScrollbarMetrics();
    htmlMetrics = emptyScrollbarMetrics();
    pageQuery = '';
    pageMarks = [];
    listMarks = [];
    listMatchCount = 0;
    pageMatchCount = 0;
    pageIndex = 0;
    listIndex = 0;
    onUserOpenDocument();
    try {
      await api.patchSettings({ last_document: { root_id: doc.root_id, rel: doc.rel } });
    } catch {
      /* non-fatal */
    }
  }

  function clampSidebar(raw: number): number {
    const layoutWidth = layoutEl?.clientWidth ?? window.innerWidth;
    const max = Math.max(SIDEBAR_MIN, layoutWidth - SIDEBAR_RIGHT_MIN);
    return Math.round(Math.min(max, Math.max(SIDEBAR_MIN, raw)));
  }

  function persistSidebar(width: number) {
    sidebarWidth = width;
    try {
      localStorage.setItem(SIDEBAR_STORAGE, String(width));
    } catch {
      /* ignore */
    }
    void api.patchSettings({ sidebar_width: width }).catch(() => undefined);
  }

  function onSplitPointerDown(event: PointerEvent) {
    event.preventDefault();
    dragging = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function onSplitPointerMove(event: PointerEvent) {
    if (!dragging || !layoutEl) return;
    const left = layoutEl.getBoundingClientRect().left;
    sidebarWidth = clampSidebar(event.clientX - left);
  }

  function onSplitPointerUp() {
    if (!dragging) return;
    dragging = false;
    persistSidebar(clampSidebar(sidebarWidth));
  }

  function onSplitDblClick() {
    persistSidebar(clampSidebar(SIDEBAR_DEFAULT));
  }

  function onSplitKeydown(event: KeyboardEvent) {
    const step = event.shiftKey ? 48 : 16;
    let next = sidebarWidth;
    if (event.key === 'ArrowLeft') next -= step;
    else if (event.key === 'ArrowRight') next += step;
    else if (event.key === 'Home') next = SIDEBAR_MIN;
    else if (event.key === 'End') next = (layoutEl?.clientWidth ?? 800) - SIDEBAR_RIGHT_MIN;
    else return;
    event.preventDefault();
    persistSidebar(clampSidebar(next));
  }

  function onTreeType(value: string) {
    query = value;
  }

  function searchFlagKey(regex: boolean, matchCase: boolean, wholeWord: boolean): string {
    return `${regex ? 1 : 0}${matchCase ? 1 : 0}${wholeWord ? 1 : 0}`;
  }

  function commitTreeSearch(value?: string) {
    if (typeof value === 'string') query = value;
    const next = query.trim();
    const flags = searchFlagKey(treeRegex, treeMatchCase, treeWholeWord);
    if (next === appliedQuery && flags === appliedFlags) {
      listQuery = query;
      return;
    }
    listQuery = query;
    searching = Boolean(next);
    scheduleDocFind(true, 'list');
    void refreshTree();
  }

  function clearSearch() {
    query = '';
    listQuery = '';
    searching = false;
    searchGen += 1;
    scheduleDocFind(true, 'list');
    void refreshTree();
  }

  function pickHistory(term: string, flags: unknown = {}) {
    const f = searchFlagsFromUnknown(flags);
    treeRegex = f.regex;
    treeMatchCase = f.matchCase;
    treeWholeWord = f.wholeWord;
    query = term;
    listQuery = term;
    rememberSearch(term, f);
    searching = true;
    scheduleDocFind(true, 'list');
    void refreshTree();
  }

  function clearListFind() {
    listQuery = '';
    scheduleDocFind(true, 'list');
  }

  function pickListHistory(term: string, flags: unknown = {}) {
    const f = searchFlagsFromUnknown(flags);
    treeRegex = f.regex;
    treeMatchCase = f.matchCase;
    treeWholeWord = f.wholeWord;
    listQuery = term;
    rememberSearch(term, f);
    scheduleDocFind(true, 'list');
  }

  function clearPageFind() {
    pageQuery = '';
    scheduleDocFind(false, 'page');
  }

  function pickPageHistory(term: string, flags: unknown = {}) {
    const f = searchFlagsFromUnknown(flags);
    pageRegex = f.regex;
    pageMatchCase = f.matchCase;
    pageWholeWord = f.wholeWord;
    pageQuery = term;
    rememberPageSearch(term, f);
    scheduleDocFind(false, 'page');
  }

  function iframeDoc(): Document | null {
    try {
      return iframeEl?.contentDocument ?? iframeEl?.contentWindow?.document ?? null;
    } catch {
      return null;
    }
  }

  const SCROLL_OVERFLOW = new Set(['auto', 'scroll', 'overlay']);

  /** Window/document scroll. An overflow box inside the page is not the window. */
  function usesWindowScrollbar(doc: Document, container: Element): boolean {
    const root = doc.scrollingElement ?? doc.documentElement;
    return container === root || container === doc.documentElement;
  }

  function overflowsY(el: HTMLElement): boolean {
    const view = el.ownerDocument.defaultView;
    if (!view) return false;
    return SCROLL_OVERFLOW.has(view.getComputedStyle(el).overflowY);
  }

  /** First overflow:auto/scroll ancestor when the document itself does not scroll. */
  function scrollableAncestor(mark: HTMLElement): HTMLElement | null {
    const doc = mark.ownerDocument;
    let node = mark.parentElement;
    while (node && node !== doc.documentElement) {
      if (node.scrollHeight > node.clientHeight + 1 && overflowsY(node)) return node;
      node = node.parentElement;
    }
    return null;
  }

  function firstConnectedMark(): HTMLElement | null {
    for (const mark of listMarks) {
      if (mark.isConnected && !isInsideTableOfContents(mark)) return mark;
    }
    for (const mark of pageMarks) {
      if (mark.isConnected && !isInsideTableOfContents(mark)) return mark;
    }
    return null;
  }

  /**
   * The scroller the thumb belongs to. The document's scrolling element, unless
   * that element does not scroll — then the scrollable ancestor of the first
   * main-body mark. Table of Contents marks are skipped so a scrollable TOC
   * sidebar does not supply the thumb metrics.
   */
  function activeHtmlScrollContainer(doc: Document, mark: HTMLElement | null): Element {
    const root = doc.scrollingElement ?? doc.documentElement;
    if (root && root.scrollHeight > root.clientHeight + 1) return root;
    if (mark) {
      const inner = scrollableAncestor(mark);
      if (inner) return inner;
    }
    return root ?? doc.documentElement;
  }

  /**
   * Visual px per CSS px. `documentElement.style.zoom` is set to `docZoom`
   * (unitless). That is the ratio docZoom.ts measures: at 50%, scrollTop 100
   * moves content 50 visual px.
   */
  function parseZoom(raw: string | null | undefined): number | null {
    const value = Number.parseFloat(raw ?? '');
    if (!Number.isFinite(value) || value < 0.1 || value > 8) return null;
    return value;
  }

  function liveHtmlZoom(doc: Document): number {
    const styled = parseZoom(doc.documentElement?.style?.getPropertyValue('zoom'));
    if (styled != null) return styled;
    const computed = parseZoom(doc.defaultView?.getComputedStyle(doc.documentElement).getPropertyValue('zoom'));
    if (computed != null) return computed;
    return docZoom > 0 && Number.isFinite(docZoom) ? docZoom : 1;
  }

  function measureHtmlScrollbar(doc: Document, frame: HTMLIFrameElement, container: Element): ScrollbarMetrics {
    const scrollHeight = container.scrollHeight || 0;
    const clientHeight = container.clientHeight || 0;
    const zoom = liveHtmlZoom(doc);
    let scrollbarWidth = 0;
    let horizontalScrollbarHeight = 0;
    if (usesWindowScrollbar(doc, container)) {
      const docEl = doc.documentElement;
      const size = zoomedScrollbarSize({
        kind: 'window',
        zoom,
        compatMode: doc.compatMode,
        frameClientWidth: frame.clientWidth,
        frameClientHeight: frame.clientHeight,
        docClientWidth: docEl.clientWidth,
        docClientHeight: docEl.clientHeight,
      });
      scrollbarWidth = size.scrollbarWidth;
      horizontalScrollbarHeight = size.horizontalScrollbarHeight;
    } else if (container instanceof HTMLElement) {
      const size = zoomedScrollbarSize({
        kind: 'inner',
        zoom,
        offsetWidth: container.offsetWidth,
        offsetHeight: container.offsetHeight,
        clientWidth: container.clientWidth,
        clientHeight: container.clientHeight,
      });
      scrollbarWidth = size.scrollbarWidth;
      horizontalScrollbarHeight = size.horizontalScrollbarHeight;
    }
    return scrollbarMetrics(scrollHeight, clientHeight, scrollbarWidth, horizontalScrollbarHeight);
  }

  function markerFractionsFor(
    marks: HTMLElement[],
    doc: Document,
    container: Element,
    zoom: number,
  ): number[] {
    const bodyMarks = filterBodyMarks(marks);
    if (!bodyMarks.length) return [];
    const root = usesWindowScrollbar(doc, container);
    const scrollTop = root
      ? (doc.defaultView?.scrollY ?? (container instanceof HTMLElement ? container.scrollTop : 0))
      : container instanceof HTMLElement
        ? container.scrollTop
        : 0;
    const containerTop = root || !(container instanceof HTMLElement) ? 0 : container.getBoundingClientRect().top;
    const scrollHeight = container.scrollHeight || 0;
    const out: number[] = [];
    for (const mark of bodyMarks) {
      if (!mark.isConnected) continue;
      const rect = mark.getBoundingClientRect();
      out.push(
        htmlMarkFraction({
          rectTop: rect.top,
          rectHeight: rect.height,
          containerTop,
          scrollTop,
          scrollHeight,
          zoom,
        }),
      );
    }
    return out;
  }

  function refreshHtmlMarkers() {
    if (!selected || isPdfHit(selected)) {
      htmlListFractions = [];
      htmlPageFractions = [];
      htmlMetrics = emptyScrollbarMetrics();
      return;
    }
    const doc = iframeDoc();
    const frame = iframeEl;
    if (!doc || !frame) {
      htmlListFractions = [];
      htmlPageFractions = [];
      htmlMetrics = emptyScrollbarMetrics();
      return;
    }
    const container = activeHtmlScrollContainer(doc, firstConnectedMark());
    htmlMetrics = measureHtmlScrollbar(doc, frame, container);
    const zoom = liveHtmlZoom(doc);
    htmlListFractions = markerFractionsFor(listMarks, doc, container, zoom);
    htmlPageFractions = markerFractionsFor(pageMarks, doc, container, zoom);
  }

  let markerList = $derived(isPdfHit(selected) ? pdfListFractions : htmlListFractions);
  let markerPage = $derived(isPdfHit(selected) ? pdfPageFractions : htmlPageFractions);
  let markerMetrics = $derived(isPdfHit(selected) ? pdfMetrics : htmlMetrics);

  function isPdfHit(doc: DocumentHit | null): boolean {
    return Boolean(doc?.rel?.toLowerCase().endsWith('.pdf'));
  }

  function docKey(doc: { root_id: string; rel: string } | null): string {
    return doc ? `${doc.root_id}:${doc.rel}` : '';
  }

  function clearOpening(doc: { root_id: string; rel: string } | null) {
    if (!doc || openingKey !== docKey(doc)) return;
    openingKey = null;
    loadedKey = docKey(doc);
  }

  function findRoot(): Document | HTMLElement | null {
    if (isPdfHit(selected)) {
      if (pdfRootEl?.isConnected) return pdfRootEl;
      return null;
    }
    const doc = iframeDoc();
    if (!doc) return null;
    return doc.body ?? doc.documentElement ?? doc;
  }

  function withBaseHref(html: string, pageUrl: string): string {
    const abs = new URL(pageUrl, window.location.href);
    const dir = `${abs.origin}${abs.pathname.replace(/[^/]+$/, '')}`;
    const tag = `<base href="${dir.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
    if (/<base\s/i.test(html)) return html;
    const withHead = html.replace(/<head([^>]*)>/i, (open) => `${open}${tag}`);
    if (withHead !== html) return withHead;
    return `<!doctype html><head>${tag}</head>${html}`;
  }

  async function loadHtmlFrame(doc: DocumentHit, el: HTMLIFrameElement) {
    const url = viewUrl(doc.root_id, doc.rel);
    const key = docKey(doc);
    delete el.dataset.readyKey;
    el.dataset.pageUrl = new URL(url, window.location.href).href;
    try {
      const res = await fetch(url, { headers: { Accept: 'text/html,*/*' } });
      if (openingKey !== key) return;
      el.dataset.readyKey = key;
      if (!res.ok) {
        el.src = url;
        return;
      }
      const html = await res.text();
      if (openingKey !== key) return;
      el.removeAttribute('sandbox');
      el.removeAttribute('src');
      el.srcdoc = withBaseHref(html, url);
    } catch {
      if (openingKey !== key) return;
      try {
        el.dataset.readyKey = key;
        el.src = url;
      } catch {
        clearOpening(doc);
      }
    }
  }

  let docFindTimer: ReturnType<typeof setTimeout> | undefined;
  let docFindGen = 0;
  let countedListQuery = '';
  let countedPageQuery = '';
  let countedListFlags = '';
  let countedPageFlags = '';

  function forgetFindCounts() {
    countedListQuery = '';
    countedPageQuery = '';
    countedListFlags = '';
    countedPageFlags = '';
  }

  function noteFindCounts() {
    countedListQuery = listQuery.trim();
    countedPageQuery = pageQuery.trim();
    countedListFlags = searchFlagKey(treeRegex, treeMatchCase, treeWholeWord);
    countedPageFlags = searchFlagKey(pageRegex, pageMatchCase, pageWholeWord);
  }

  async function runAllFinds(focusList = false, gen = docFindGen, searchGen = tocSearchGen) {
    const doc = findRoot();
    if (!doc) {
      listMarks = [];
      pageMarks = [];
      listIndex = 0;
      pageIndex = 0;
      listMatchCount = 0;
      pageMatchCount = 0;
      refreshHtmlMarkers();
      return;
    }
    let found: { list: HTMLElement[]; page: HTMLElement[] };
    try {
      found = await applyFinds(
        doc,
        listQuery,
        pageQuery,
        (layer, count) => {
          if (gen !== docFindGen) return;
          if (layer === 'list') listMatchCount = count;
          else pageMatchCount = count;
        },
        () => gen !== docFindGen,
        {
          list: { regex: treeRegex, matchCase: treeMatchCase, wholeWord: treeWholeWord },
          page: { regex: pageRegex, matchCase: pageMatchCase, wholeWord: pageWholeWord },
          byteSize: selected?.size ?? 0,
        },
        (layer, parallel) => {
          if (gen !== docFindGen) return;
          if (layer === 'list') listFindParallel = parallel;
          else pageFindParallel = parallel;
        },
        (layer, count) => {
          if (gen !== docFindGen) return;
          if (layer === 'list') listFindThreads = count;
          else pageFindThreads = count;
        },
      );
    } catch {
      listMarks = [];
      pageMarks = [];
      listIndex = 0;
      pageIndex = 0;
      listMatchCount = 0;
      pageMatchCount = 0;
      refreshHtmlMarkers();
      if (gen === docFindGen && placeHit && selected && docKey(selected) === placeHit.key) finishPlaceHit();
      if (gen === docFindGen && iframeEl?.dataset.readyKey === docKey(selected)) finishTocSearch(searchGen);
      return;
    }
    if (gen !== docFindGen) return;
    listMarks = found.list;
    pageMarks = found.page;
    listMatchCount = found.list.length;
    pageMatchCount = found.page.length;
    noteFindCounts();
    syncOpenFileMatchCount();
    const pendingIndex = placeHit && selected && docKey(selected) === placeHit.key ? placeHit.index : null;
    const scrollList = Boolean(listMarks.length) && (pendingIndex !== null || focusList || !pageQuery.trim());
    const scrollPage = Boolean(pageMarks.length) && pendingIndex === null && !scrollList;
    if (listMarks.length) {
      // The document-list search highlights list marks. pageMarks is the separate
      // "Find in page" layer and stays on that box's own query.
      listIndex = reveal(listMarks, pendingIndex ?? (focusList ? 0 : listIndex), 'list', scrollList);
    } else {
      listIndex = 0;
    }
    if (pageMarks.length) {
      pageIndex = reveal(pageMarks, focusList ? pageIndex : 0, 'page', scrollPage);
    } else {
      pageIndex = 0;
    }
    if (pendingIndex !== null) finishPlaceHit();
    refreshHtmlMarkers();
    // A find against the previous document must not release this open's gate.
    if (gen === docFindGen && iframeEl?.dataset.readyKey === docKey(selected)) finishTocSearch(searchGen);
  }

  function scheduleDocFind(focusList: boolean, which: 'list' | 'page' | 'both', pdfJumpTo: PdfMatchJump | null = null) {
    const gen = ++docFindGen;
    const searchGen = tocSearchGen;
    forgetFindCounts();
    if (which === 'list' || which === 'both') {
      listFinding = Boolean(listQuery.trim());
      listFindParallel = false;
      listFindThreads = 0;
      listMatchCount = 0;
    }
    if (which === 'page' || which === 'both') {
      pageFinding = Boolean(pageQuery.trim());
      pageFindParallel = false;
      pageFindThreads = 0;
      pageMatchCount = 0;
    }
    clearTimeout(docFindTimer);
    if (isPdfHit(selected) && pdfApi) {
      const runPdf = () => {
        if (gen !== docFindGen || !pdfApi) return;
        const waiting = searchGen === tocSearchGen && Boolean(tocPlan && !tocPlan.searchDone);
        // A clicked hit must stay the list-search highlight. A page-box search
        // uses the same finder and would replace it.
        if (pdfJumpTo) {
          if (listQuery.trim()) {
            pdfApi.search('list', listQuery, { regex: treeRegex, matchCase: treeMatchCase, wholeWord: treeWholeWord }, pdfJumpTo);
            if (waiting) armTocSearch('match');
          } else {
            pdfApi.showPage(pdfJumpTo.page);
            if (waiting) armTocSearch('page');
            listFinding = false;
          }
          return;
        }
        let startedFind = false;
        if (which === 'list' || which === 'both') {
          if (listQuery.trim()) {
            pdfApi.search('list', listQuery, { regex: treeRegex, matchCase: treeMatchCase, wholeWord: treeWholeWord });
            startedFind = true;
          } else {
            pdfApi.clear('list');
            listFinding = false;
          }
        }
        if (which === 'page' || which === 'both') {
          if (pageQuery.trim()) {
            pdfApi.search('page', pageQuery, { regex: pageRegex, matchCase: pageMatchCase, wholeWord: pageWholeWord });
            startedFind = true;
          } else {
            pdfApi.clear('page');
            pageFinding = false;
          }
        }
        if (waiting && startedFind) armTocSearch('find');
      };
      if (!listQuery.trim() && !pageQuery.trim()) {
        runPdf();
        return;
      }
      docFindTimer = setTimeout(runPdf, 40);
      return;
    }
    const run = () => {
      void runAllFinds(focusList, gen, searchGen).finally(() => {
        if (gen !== docFindGen) return;
        listFinding = false;
        pageFinding = false;
        listFindParallel = false;
        pageFindParallel = false;
        listFindThreads = 0;
        pageFindThreads = 0;
      });
    };
    if (!listQuery.trim() && !pageQuery.trim()) {
      run();
      return;
    }
    docFindTimer = setTimeout(run, 40);
  }

  function onListType(value: string) {
    listQuery = value;
  }

  function commitListSearch(value?: string) {
    if (typeof value === 'string') listQuery = value;
    scheduleDocFind(true, 'list');
  }

  function onPageType(value: string) {
    pageQuery = value;
  }

  function commitPageSearch(value?: string) {
    if (typeof value === 'string') pageQuery = value;
    scheduleDocFind(false, 'page');
  }

  function listFindNext() {
    if (isPdfHit(selected)) {
      if (!pdfListTotal) scheduleDocFind(true, 'list');
      else pdfApi?.again('list', false);
      return;
    }
    if (listMarks.length === 0) {
      scheduleDocFind(true, 'list');
      return;
    }
    listIndex = reveal(listMarks, listIndex + 1, 'list');
  }

  function listFindPrev() {
    if (isPdfHit(selected)) {
      if (!pdfListTotal) scheduleDocFind(true, 'list');
      else pdfApi?.again('list', true);
      return;
    }
    if (listMarks.length === 0) {
      scheduleDocFind(true, 'list');
      return;
    }
    listIndex = reveal(listMarks, listIndex - 1, 'list');
  }

  function pageFindNext() {
    if (isPdfHit(selected)) {
      if (!pdfPageTotal) scheduleDocFind(false, 'page');
      else pdfApi?.again('page', false);
      return;
    }
    if (pageMarks.length === 0) {
      scheduleDocFind(false, 'page');
      return;
    }
    pageIndex = reveal(pageMarks, pageIndex + 1, 'page');
  }

  function pageFindPrev() {
    if (isPdfHit(selected)) {
      if (!pdfPageTotal) scheduleDocFind(false, 'page');
      else pdfApi?.again('page', true);
      return;
    }
    if (pageMarks.length === 0) {
      scheduleDocFind(false, 'page');
      return;
    }
    pageIndex = reveal(pageMarks, pageIndex - 1, 'page');
  }

  function onIframeLoad() {
    const readyKey = iframeEl?.dataset.readyKey ?? null;
    // about:blank fires load before srcdoc is ready. Ignore it so the first
    // hit click still has placeHit when the real document arrives.
    if (!shouldAcceptIframeLoad(selected, isPdfHit(selected), readyKey)) return;
    if (selected && !isPdfHit(selected) && readyKey && readyKey === docKey(selected)) {
      clearOpening(selected);
      const shown = iframeDoc();
      if (shown) {
        requestAnimationFrame(() => {
          if (!selected || isPdfHit(selected) || docKey(selected) !== readyKey) return;
          pageSummary = formatPages(estimatePrintedPages(shown), true);
        });
      }
    }
    iframeCopyCleanup?.();
    iframeCopyCleanup = null;
    // New document content, not a user open. A click in the list already reset zoom.
    if (!isPdfHit(selected)) onDocumentContentReload();
    scheduleDocFind(Boolean(listQuery.trim()), 'both');
    const doc = iframeDoc();
    const frame = iframeEl;
    if (!doc || !frame) return;
    const onFrameWheel = (event: WheelEvent) => {
      onDocumentWheel(event);
    };
    const onFrameKey = (event: KeyboardEvent) => {
      if (handleBookmarkShortcut(event, () => openBookmarkEditor())) return;
      onZoomKey(event);
    };
    doc.addEventListener('wheel', onFrameWheel, { capture: true, passive: false });
    doc.addEventListener('keydown', onFrameKey, true);
    const handler = (event: MouseEvent) => {
      const text =
        selectedTextIn(doc.body ?? doc) || wordAtPoint(doc, event.clientX, event.clientY);
      const img = event.target instanceof HTMLImageElement ? event.target : null;
      event.preventDefault();
      event.stopPropagation();
      const rect = frame.getBoundingClientRect();
      selectionButton = null;
      docMenu = {
        x: event.clientX + rect.left,
        y: event.clientY + rect.top,
        text,
        image: text ? null : img,
        range: frameSelectionRange(doc),
      };
    };
    doc.addEventListener('contextmenu', handler);
    const onLink = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (event.defaultPrevented) return;
      const view = doc.defaultView;
      if (!view) return;
      const node = event.target;
      const el =
        node instanceof view.Element ? node : node instanceof view.Node ? node.parentElement : null;
      const anchor = el?.closest('a[href], area[href]');
      if (!anchor) return;
      const where = (anchor.getAttribute('target') || '').toLowerCase();
      if (where === '_blank' || where === '_parent' || where === '_top') return;
      const pageUrl = frame.dataset.pageUrl || '';
      const rawHref = anchor.getAttribute('href') || '';
      const hrefValue = (anchor as HTMLAnchorElement).href;
      const resolved = typeof hrefValue === 'string' && hrefValue ? hrefValue : rawHref;
      const hash = hashForSameFile(rawHref, resolved, pageUrl);
      if (!hash) return;
      event.preventDefault();
      revealHash(doc, hash);
    };
    doc.addEventListener('click', onLink, true);
    const view = doc.defaultView;
    const onFrameScroll = () => {
      selectionButton = null;
      noteReadingScroll();
    };
    view?.addEventListener('scroll', onFrameScroll, { passive: true });
    const onFrameResize = () => refreshHtmlMarkers();
    view?.addEventListener('resize', onFrameResize);
    let frameObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      frameObserver = new ResizeObserver(onFrameResize);
      frameObserver.observe(frame);
      // Late images and fonts grow the document after the first load event.
      if (doc.documentElement) frameObserver.observe(doc.documentElement);
      if (doc.body) frameObserver.observe(doc.body);
    }
    const onFrameMouseDown = () => {
      selectionButton = null;
    };
    const onFrameSelectEnd = () => {
      setTimeout(() => updateSelectionButton(doc), 0);
    };
    doc.addEventListener('mousedown', onFrameMouseDown, true);
    doc.addEventListener('mouseup', onFrameSelectEnd, true);
    doc.addEventListener('keyup', onFrameSelectEnd, true);
    const isCurrent = Boolean(selected && !isPdfHit(selected) && frame.dataset.readyKey === docKey(selected));
    const placingHtml = Boolean(placeHit && selected && docKey(selected) === placeHit.key);
    let stopHighlights: () => void = () => undefined;
    if (isCurrent) {
      requestAnimationFrame(() => {
        if (iframeDoc() !== doc) return;
        const paint = () => {
          if (iframeDoc() !== doc) return;
          repaintOpenHighlights();
          scheduleStatusCheck();
        };
        if (placingHtml) {
          paint();
          return;
        }
        void resumeReading('html').then(paint);
      });
      // Pages that rebuild their own content: re-resolve and repaint after it settles.
      stopHighlights = watchHighlights(doc, () => {
        if (iframeDoc() === doc) repaintOpenHighlights();
      });
    }
    const indexCtl = attachSideIndex(
      doc,
      frame.dataset.pageUrl || '',
      (sync) => {
        syncIndex = sync;
        if (!sync) return;
        showSyncContents = true;
        if (selected && docKey(selected) === tocFollowKey && tocOpenReady(tocPlan)) {
          applyTocFollow(tocFollowKey, tocFollowGen, 0);
        }
      },
      (box) => {
        const el = indexLineEl;
        if (!el) return;
        if (!box || (selected && isPdfHit(selected))) {
          el.style.display = 'none';
          return;
        }
        el.style.display = 'block';
        el.style.top = `${box.top}px`;
        el.style.left = `${box.left}px`;
        el.style.width = `${box.width}px`;
      },
    );
    sideIndexCtl = indexCtl;
    iframeCopyCleanup = () => {
      doc.removeEventListener('wheel', onFrameWheel, { capture: true });
      doc.removeEventListener('keydown', onFrameKey, true);
      doc.removeEventListener('contextmenu', handler);
      doc.removeEventListener('click', onLink, true);
      view?.removeEventListener('scroll', onFrameScroll);
      view?.removeEventListener('resize', onFrameResize);
      frameObserver?.disconnect();
      doc.removeEventListener('mousedown', onFrameMouseDown, true);
      doc.removeEventListener('mouseup', onFrameSelectEnd, true);
      doc.removeEventListener('keyup', onFrameSelectEnd, true);
      stopHighlights();
      try {
        clearHighlights(doc);
      } catch {
        /* frame already gone */
      }
      indexCtl.destroy();
      if (sideIndexCtl === indexCtl) sideIndexCtl = null;
      syncIndex = null;
      if (indexLineEl) indexLineEl.style.display = 'none';
    };
  }

  async function copyHtmlSelection() {
    const menu = docMenu;
    if (!menu) return;
    try {
      if (menu.text) await copyToClipboard(menu.text);
      else if (menu.image) await copyImageToClipboard(menu.image);
    } catch {
      if (menu.text) await copyToClipboard(menu.text);
    }
    docMenu = null;
  }

  function onPdfApi(api: PdfFindApi) {
    pdfApi = api;
  }

  function onPdfFindUpdate(info: { layer: PdfFindLayer; current: number; total: number; pending: boolean }) {
    if (info.layer === 'list') {
      pdfListCurrent = info.current;
      pdfListTotal = info.total;
      listMatchCount = info.total;
      listFinding = info.pending;
    } else {
      pdfPageCurrent = info.current;
      pdfPageTotal = info.total;
      pageMatchCount = info.total;
      pageFinding = info.pending;
    }
    if (!info.pending) {
      noteFindCounts();
      syncOpenFileMatchCount();
    }
  }

  function findPos(layer: 'list' | 'page'): string {
    if (isPdfHit(selected)) {
      const total = layer === 'list' ? pdfListTotal : pdfPageTotal;
      const pos = layer === 'list' ? pdfListCurrent : pdfPageCurrent;
      return total ? `${pos} / ${total}` : '0 / 0';
    }
    const marks = layer === 'list' ? listMarks : pageMarks;
    const index = layer === 'list' ? listIndex : pageIndex;
    return findCounterLabel(index, marks.length);
  }

  function findHasHits(layer: 'list' | 'page'): boolean {
    if (isPdfHit(selected)) return (layer === 'list' ? pdfListTotal : pdfPageTotal) > 0;
    return (layer === 'list' ? listMarks : pageMarks).length > 0;
  }

  function onPdfReady(root: HTMLElement) {
    pdfRootEl = root;
    heldHtml = null;
    const placingPdf = placeHit && selected && isPdfHit(selected) && docKey(selected) === placeHit.key ? placeHit : null;
    if (selected && isPdfHit(selected)) {
      loadedKey = docKey(selected);
      if (openingKey === loadedKey) openingKey = null;
      attachPdfReading(root);
      if (!placingPdf) {
        requestAnimationFrame(() => {
          void resumeReading('pdf').then(() => scheduleStatusCheck());
        });
      }
    }
    const jump = placingPdf ? pdfJump(placingPdf) : null;
    if (jump) {
      placeHit = null;
      scheduleDocFind(true, 'list', jump);
      return;
    }
    const queries = Boolean(listQuery.trim() || pageQuery.trim());
    scheduleDocFind(Boolean(listQuery.trim()), 'both');
    if (placingPdf?.page) pdfApi?.showPage(placingPdf.page);
    if (placingPdf) placeHit = null;
    // A list or page query lands from the finder. A hit page with no query lands
    // from showPage. Neither means this open had no search scroll.
    if (queries) return;
    if (placingPdf?.page) {
      armTocSearch('page');
      return;
    }
    if (tocPlan && !tocPlan.searchDone && selected && docKey(selected) === tocFollowKey) {
      finishTocSearch(tocSearchGen);
    }
  }

  function onPdfPageProgress(loaded: number, total: number, src: string) {
    if (!selected || !isPdfHit(selected)) return;
    if (viewUrl(selected.root_id, selected.rel) !== src) return;
    pageSummary = formatPageLoad(loaded, total);
  }

  function onPdfSettled(src: string) {
    if (!selected || !isPdfHit(selected)) return;
    if (viewUrl(selected.root_id, selected.rel) !== src) return;
    if (loadedKey === docKey(selected)) return;
    if (openingKey === docKey(selected)) openingKey = null;
  }

  function onKeydown(event: KeyboardEvent) {
    if (handleBookmarkShortcut(event, () => openBookmarkEditor())) return;
    if (onZoomKey(event)) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && selected) {
      event.preventDefault();
      pageFindInput?.focus();
      pageFindInput?.select();
      return;
    }
    if (event.key === 'F3' && selected) {
      event.preventDefault();
      if (event.shiftKey) pageFindPrev();
      else pageFindNext();
      return;
    }
    if (event.key === 'Escape') {
      pathMenu = null;
      projectMenu = null;
      if (helpOpen) helpOpen = false;
      if (folderDialog) folderDialog = false;
      if (projectDialog) projectDialog = null;
      menuOpen = false;
    }
  }

  function onWindowClick() {
    menuOpen = false;
  }

  function webviewApi():
    | {
        toggle_fullscreen?: () => Promise<unknown>;
        toggle_maximize?: () => Promise<unknown>;
        minimize?: () => Promise<unknown>;
        close_app?: () => Promise<unknown>;
        start_resize?: (edge: string) => Promise<unknown>;
        start_drag?: () => Promise<unknown>;
      }
    | undefined {
    return (
      window as unknown as {
        pywebview?: {
          api?: {
            toggle_fullscreen?: () => Promise<unknown>;
            toggle_maximize?: () => Promise<unknown>;
            minimize?: () => Promise<unknown>;
            close_app?: () => Promise<unknown>;
            start_resize?: (edge: string) => Promise<unknown>;
            start_drag?: () => Promise<unknown>;
          };
        };
      }
    ).pywebview?.api;
  }

  function startWinResize(edge: string, e?: PointerEvent) {
    e?.preventDefault();
    e?.stopPropagation();
    void webviewApi()?.start_resize?.(edge);
  }

  function isTopbarInteractive(t: EventTarget | null): boolean {
    if (!(t instanceof Element)) return false;
    return Boolean(
      t.closest(
        'button, a, input, select, textarea, .zoom-readout, .window-chrome, .win-resize, .menu, .search-wrap, .path-menu',
      ),
    );
  }

  function onTopbarPointerDown(e: PointerEvent) {
    if (!inWebview || e.button !== 0) return;
    if (isTopbarInteractive(e.target)) return;
    const origin = { x: e.clientX, y: e.clientY };
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - origin.x;
      const dy = ev.clientY - origin.y;
      if (dx * dx + dy * dy < 36) return;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      void webviewApi()?.start_drag?.();
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
  }

  function onTopbarDblClick(e: MouseEvent) {
    if (!inWebview) return;
    if (isTopbarInteractive(e.target)) return;
    e.preventDefault();
    void webviewApi()?.toggle_maximize?.();
  }

  function openPathMenu(
    event: MouseEvent,
    rootPath: string,
    rel: string,
    file = false,
    rootId = '',
  ) {
    event.preventDefault();
    event.stopPropagation();
    pathMenu = {
      x: event.clientX,
      y: event.clientY,
      full: windowsFullPath(rootPath, rel),
      rel: windowsRelPath(rel),
      file,
      rootId,
      relApi: rel,
    };
  }

  async function launchMenuFile() {
    const menu = pathMenu;
    pathMenu = null;
    if (!menu?.file || !menu.rootId) return;
    try {
      await api.launchDocument(menu.rootId, menu.relApi);
    } catch {
      /* the default app reports its own errors */
    }
  }

  async function revealMenuPath() {
    const menu = pathMenu;
    pathMenu = null;
    if (!menu?.rootId) return;
    error = null;
    try {
      await api.revealDocument(menu.rootId, menu.relApi);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }

  $effect(() => {
    if (!menuOpen) return;
    const el = projectMenuEl;
    queueMicrotask(() => focusFirstMenuItem(el, '.current'));
  });

  $effect(() => {
    const el = iframeEl;
    const doc = heldHtml ?? (selected && !isPdfHit(selected) ? selected : null);
    if (!el || !doc) return;
    void loadHtmlFrame(doc, el);
  });

  async function pingServer() {
    try {
      const health = await api.health();
      serverOk = health.status === 'ok';
      if (health.version) version = health.version;
    } catch {
      serverOk = false;
    }
  }

  onMount(() => {
    void boot();
    void pingServer();
    const healthTick = setInterval(() => void pingServer(), 4000);
    const stopWatch = api.watchSettings(applySharedSettings);
    const onResize = () => {
      sidebarWidth = clampSidebar(sidebarWidth);
    };
    const syncWebview = () => {
      inWebview =
        document.documentElement.getAttribute('data-webview') === '1' || Boolean(webviewApi());
    };
    syncWebview();
    const webviewTick = setInterval(() => {
      syncWebview();
      if (inWebview) clearInterval(webviewTick);
    }, 200);
    window.addEventListener('keydown', onKeydown);
    window.addEventListener('click', onWindowClick);
    window.addEventListener('resize', onResize);
    window.addEventListener('wheel', onBlockedZoomWheel, { capture: true, passive: false });
    const onPageHide = () => flushReading(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushReading(true);
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      flushReading(true);
      pdfScrollCleanup?.();
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
      iframeCopyCleanup?.();
      stopWatch();
      clearInterval(healthTick);
      clearInterval(webviewTick);
      endZoomScrub();
      window.removeEventListener('keydown', onKeydown);
      window.removeEventListener('click', onWindowClick);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('wheel', onBlockedZoomWheel, { capture: true });
    };
  });
</script>

<div class="app">
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <header class="topbar" onpointerdown={onTopbarPointerDown} ondblclick={onTopbarDblClick}>
    <div class="menubar">
      <div class="menu">
        <button
          class="menu-btn"
          type="button"
          class:open={menuOpen}
          aria-haspopup="true"
          aria-expanded={menuOpen}
          onclick={(e) => {
            e.stopPropagation();
            menuOpen = !menuOpen;
          }}
        >
          {rootLabel}
        </button>
        {#if menuOpen}
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div
            class="menu-backdrop"
            onclick={() => (menuOpen = false)}
            onpointerdown={(e) => {
              e.preventDefault();
              menuOpen = false;
            }}
          ></div>
          <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
          <div
            class="menu-drop project-menu"
            bind:this={projectMenuEl}
            role="presentation"
            onclick={(e) => e.stopPropagation()}
            onkeydown={onMenuKeydown}
          >
            <div class="menu-col projects" role="menu" aria-label="Projects">
              <div class="menu-heading">Projects</div>
              <div class="menu-col-scroll">
                {#each projects as proj (proj.slug)}
                  <button
                    type="button"
                    role="menuitem"
                    data-menu-item
                    class:current={proj.slug === currentSlug}
                    onclick={() => void selectProject(proj.slug)}
                    oncontextmenu={(e) => openProjectContextMenu(e, proj)}
                  >
                    {proj.slug === currentSlug ? '● ' : '○ '}{proj.name}
                  </button>
                {/each}
              </div>
              <div class="menu-col-foot">
                <button
                  type="button"
                  role="menuitem"
                  data-menu-item
                  onclick={() => {
                    menuOpen = false;
                    projectNameDraft = '';
                    projectFolderDraft = '';
                    error = null;
                    projectDialog = 'new';
                  }}
                >+ New project…</button>
              </div>
            </div>
            <div class="menu-col folders">
              <div class="menu-heading">Folders in this project</div>
              <div class="menu-col-scroll">
                {#if !currentSlug}
                  <div class="menu-hint">Create a project, then add documentation folders.</div>
                {:else if (currentProject?.folders.length ?? 0) === 0}
                  <div class="menu-hint">No folders yet. Add one below.</div>
                {:else}
                  {#each currentProject?.folders || [] as folder (folder.id)}
                    <label
                      class="folder-check"
                      oncontextmenu={(e) => openPathMenu(e, folder.path, '', false, folder.id)}
                    >
                      <input
                        type="checkbox"
                        data-menu-item
                        checked={folder.enabled}
                        onchange={(e) => void toggleFolder(folder.id, e.currentTarget.checked)}
                      />
                      <span title={folder.path}>{folderLabel(folder.path)}</span>
                      <button
                        type="button"
                        class="folder-remove"
                        title="Remove folder from project"
                        onclick={() => void removeFolder(folder.id)}
                      >×</button>
                    </label>
                  {/each}
                {/if}
              </div>
              <div class="menu-col-foot">
                <button type="button" data-menu-item onclick={openFolderDialog} disabled={!currentSlug}>
                  + Add folder…
                </button>
              </div>
            </div>
          </div>
        {/if}
      </div>
      <div class="brand">
        <h1>Local HTML Reader</h1>
        <span title={rootLabel}>{rootLabel}</span>
      </div>
    </div>
    <div class="topbar-spacer" title="Drag to move. Double-click to maximize"></div>
    <button
      class="menu-btn"
      type="button"
      title="Supported formats and limits"
      onclick={(e) => {
        e.stopPropagation();
        helpOpen = true;
      }}
    >Help</button>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <span
      class="zoom-readout"
      title="Drag up or down to zoom the document. Double-click to reset to 100%."
      onpointerdown={onZoomReadoutPointerDown}
      onpointermove={onZoomReadoutPointerMove}
      onpointerup={onZoomReadoutPointerEnd}
      onpointercancel={onZoomReadoutPointerEnd}
      onlostpointercapture={onZoomReadoutPointerEnd}
      ondblclick={onZoomReadoutDblClick}
    >{zoomReadout(docZoom)}</span>
    <div class="status">
      <span>v{version || '…'}</span>
      <span
        class="server-dot"
        class:ok={serverOk}
        class:down={!serverOk}
        title={serverOk ? 'Connected to server' : 'Server disconnected'}
        aria-label={serverOk ? 'Connected to server' : 'Server disconnected'}
      ></span>
    </div>
    {#if inWebview}
      <div class="window-chrome" role="group" aria-label="Window">
        <button
          type="button"
          class="window-chrome-btn"
          title="Minimize"
          onclick={() => void webviewApi()?.minimize?.()}
        >─</button>
        <button
          type="button"
          class="window-chrome-btn"
          title="Maximize"
          onclick={() => void webviewApi()?.toggle_maximize?.()}
        >□</button>
        <button
          type="button"
          class="window-chrome-btn window-chrome-close"
          title="Close"
          onclick={() => void webviewApi()?.close_app?.()}
        >✕</button>
      </div>
    {/if}
  </header>
  {#if inWebview}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="win-resize s" onpointerdown={(e) => startWinResize('bottom', e)}></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="win-resize w" onpointerdown={(e) => startWinResize('left', e)}></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="win-resize sw" onpointerdown={(e) => startWinResize('bottom-left', e)}></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="win-resize se" onpointerdown={(e) => startWinResize('bottom-right', e)}></div>
  {/if}

  <main
    class="layout"
    class:dragging
    bind:this={layoutEl}
    style={`grid-template-columns: ${sidebarWidth}px 6px minmax(0, 1fr);`}
  >
    <section class="pane sidebar">
      <div class="side-tabs" role="tablist" aria-label="Left pane">
        <button
          type="button"
          role="tab"
          class="side-tab"
          class:on={sideTab === 'documents'}
          aria-selected={sideTab === 'documents'}
          onclick={() => (sideTab = 'documents')}
        >Documents</button>
        <button
          type="button"
          role="tab"
          class="side-tab"
          class:on={sideTab === 'bookmarks'}
          aria-selected={sideTab === 'bookmarks'}
          onclick={() => {
            sideTab = 'bookmarks';
            void loadRecent();
          }}
        >Bookmarks{#if bookmarks.length}<span class="side-tab-count">{bookmarks.length}</span>{/if}</button>
      </div>
      {#if sideTab === 'bookmarks'}
        <div class="scroll">
          <BookmarksPanel
            {bookmarks}
            tags={bookmarkTags}
            recent={recentReading}
            selectedTags={bookmarkTagFilter}
            openKey={selected ? docKey(selected) : null}
            treeView={bookmarkView.tree}
            openTags={bookmarkView.open_tags}
            readOnly={bookmarksReadOnly}
            onToggleTag={toggleBookmarkTag}
            onOpenBookmark={openBookmark}
            onOpenRecent={openRecent}
            onEdit={editBookmark}
            onDelete={(b) => void deleteBookmark(b)}
            onConfirm={(b) => void confirmBookmark(b)}
            onSetTreeView={setBookmarkTree}
            onToggleFolder={toggleBookmarkFolder}
          />
        </div>
      {:else}
      <div class="pane-head">
        <SearchField
          value={query}
          placeholder="Search documents"
          ariaLabel="Search documents by text"
          history={searchHistory}
          searching={searching}
          parallel={searchWorkers.length > 1}
          threadCount={searchWorkers.length}
          onInput={onTreeType}
          onClear={clearSearch}
          onPick={pickHistory}
          onRemove={removeSearchHistory}
          onCommitHistory={rememberSearch}
          onSearch={commitTreeSearch}
          regex={treeRegex}
          matchCase={treeMatchCase}
          wholeWord={treeWholeWord}
          onRegexChange={(on) => {
            treeRegex = on;
            if (query.trim()) void commitTreeSearch();
            else if (listQuery.trim()) commitListSearch();
          }}
          onMatchCaseChange={(on) => {
            treeMatchCase = on;
            if (query.trim()) void commitTreeSearch();
            else if (listQuery.trim()) commitListSearch();
          }}
          onWholeWordChange={(on) => {
            treeWholeWord = on;
            if (query.trim()) void commitTreeSearch();
            else if (listQuery.trim()) commitListSearch();
          }}
          bindInput={(el) => {
            treeSearchInput = el;
          }}
        />
        <div class="muted">
          {#if searching}
            Searching… {fileCount} matching file{fileCount === 1 ? '' : 's'}
          {:else if appliedQuery}
            {fileCount} matching file{fileCount === 1 ? '' : 's'}
            {#if truncated} (truncated){/if}
          {:else if loading}
            Loading…
          {:else}
            {@const stats = libraryStats(tree)}
            {stats.files} file{stats.files === 1 ? '' : 's'} · {formatMb(stats.bytes)}
            {#if truncated} (truncated){/if}
          {/if}
        </div>
      </div>
      {#if error && !folderDialog && !projectDialog}
        <div class="error">{error}</div>
      {/if}
      <SearchResults
        nodes={tree}
        {selected}
        {openingKey}
        query={appliedQuery}
        regex={treeRegex}
        matchCase={treeMatchCase}
        wholeWord={treeWholeWord}
        context={searchContext}
        allHits={searchAllHits}
        {loading}
        noRoots={roots.filter((r) => r.enabled !== false).length === 0}
        {searching}
        onContext={setSearchContext}
        onAllHits={setSearchAllHits}
        onOpen={openDoc}
        onOpenHit={openAtHit}
        onPathMenu={(e, node) => openPathMenu(e, node.root_path, node.rel, node.kind === 'file', node.root_id)}
        focusSearch={focusTreeSearch}
      />
      {#if searching && searchWorkers.length}
        <ol class="search-workers">
          {#each searchWorkers as worker (worker.slot)}
            <li>
              <span class="search-worker-n">{worker.slot}.</span>
              <span class="search-worker-name" title={worker.name}>{worker.name}</span>
              <span class="search-worker-size">{formatMb(worker.size)}</span>
            </li>
          {/each}
        </ol>
      {/if}
      {/if}
    </section>

    <button
      class="splitter"
      class:active={dragging}
      type="button"
      aria-label="Resize document list"
      onpointerdown={onSplitPointerDown}
      onpointermove={onSplitPointerMove}
      onpointerup={onSplitPointerUp}
      onpointercancel={onSplitPointerUp}
      ondblclick={onSplitDblClick}
      onkeydown={onSplitKeydown}
    ></button>

    <section class="viewer">
      {#if selected}
        <div class="viewer-bar">
          <div class="doc-heading">
            <div class="doc-title-row">
              <code
                class="doc-path"
                title={windowsFullPath(selected.root_path, selected.rel)}
                oncontextmenu={(e) => {
                  if (!selected) return;
                  openPathMenu(e, selected.root_path, selected.rel, true, selected.root_id);
                }}
              >{windowsRelPath(selected.rel)}</code>
              <button
                class="btn-ghost btn-small bookmark-btn"
                type="button"
                disabled={bookmarksReadOnly}
                title={bookmarksReadOnly ? BOOKMARKS_READ_ONLY_NOTICE : 'Bookmark this spot, or the selected text (Ctrl+D)'}
                onclick={() => openBookmarkEditor()}
              >Bookmark</button>
            </div>
            {#if pageSummary}
              <div class="doc-pages">{pageSummary}</div>
            {/if}
          </div>
          <div class="page-finds">
            {#if showSyncContents && !isPdfHit(selected)}
              <button
                class="sync-contents"
                type="button"
                title="Scroll the contents to the place shown in the document"
                onclick={() => syncIndex?.()}
              >Sync Contents</button>
            {:else}
              <span class="sync-contents sync-contents-spacer" aria-hidden="true">Sync Contents</span>
            {/if}
            <div class="page-finds-center">
            <form
              class="page-find list-find"
              onsubmit={(e) => {
                e.preventDefault();
                listFindNext();
              }}
            >
              <span class="find-count">
                {findPos('list')}
              </span>
              <SearchField
                value={listQuery}
                placeholder="From list search"
                ariaLabel="Search this page for the document-list search term"
                history={searchHistory}
                searching={listFinding}
                parallel={listFindParallel}
                threadCount={listFindThreads}
                extraClass="list-find-field"
                onInput={onListType}
                onClear={clearListFind}
                onPick={pickListHistory}
                onRemove={removeSearchHistory}
                onCommitHistory={rememberSearch}
                onSearch={commitListSearch}
                onNext={listFindNext}
                onPrev={listFindPrev}
                regex={treeRegex}
                matchCase={treeMatchCase}
                wholeWord={treeWholeWord}
                onRegexChange={(on) => {
                  treeRegex = on;
                  if (query.trim()) void commitTreeSearch();
                  else if (listQuery.trim()) commitListSearch();
                }}
                onMatchCaseChange={(on) => {
                  treeMatchCase = on;
                  if (query.trim()) void commitTreeSearch();
                  else if (listQuery.trim()) commitListSearch();
                }}
                onWholeWordChange={(on) => {
                  treeWholeWord = on;
                  if (query.trim()) void commitTreeSearch();
                  else if (listQuery.trim()) commitListSearch();
                }}
              />
              <button class="btn-ghost btn-small" type="button" onclick={listFindPrev} disabled={!findHasHits('list')}>Prev</button>
              <button class="btn-ghost btn-small" type="submit" disabled={!listQuery.trim()}>Next</button>
            </form>
            <form
              class="page-find"
              onsubmit={(e) => {
                e.preventDefault();
                pageFindNext();
              }}
            >
              <SearchField
                value={pageQuery}
                placeholder="Find in page"
                ariaLabel="Find in the open document"
                history={pageHistory}
                searching={pageFinding}
                parallel={pageFindParallel}
                threadCount={pageFindThreads}
                extraClass="page-find-field"
                onInput={onPageType}
                onClear={clearPageFind}
                onPick={pickPageHistory}
                onRemove={removePageHistory}
                onCommitHistory={rememberPageSearch}
                onSearch={commitPageSearch}
                onNext={pageFindNext}
                onPrev={pageFindPrev}
                regex={pageRegex}
                matchCase={pageMatchCase}
                wholeWord={pageWholeWord}
                onRegexChange={(on) => {
                  pageRegex = on;
                  if (pageQuery.trim()) commitPageSearch();
                }}
                onMatchCaseChange={(on) => {
                  pageMatchCase = on;
                  if (pageQuery.trim()) commitPageSearch();
                }}
                onWholeWordChange={(on) => {
                  pageWholeWord = on;
                  if (pageQuery.trim()) commitPageSearch();
                }}
                bindInput={(el) => {
                  pageFindInput = el;
                }}
              />
              <span class="find-count">
                {findPos('page')}
              </span>
              <button class="btn-ghost btn-small" type="button" onclick={pageFindPrev} disabled={!findHasHits('page')}>Prev</button>
              <button class="btn-ghost btn-small" type="submit" disabled={!pageQuery.trim()}>Next</button>
            </form>
            </div>
            <span class="sync-contents sync-contents-spacer" aria-hidden="true">Sync Contents</span>
          </div>
        </div>
        <div class="viewer-stage">
          <div class="index-line" bind:this={indexLineEl}></div>
          <SearchMarkers list={markerList} page={markerPage} metrics={markerMetrics} />
          {#if selected && (!isPdfHit(selected) || heldHtml)}
            {#key `${(heldHtml ?? selected).root_id}:${(heldHtml ?? selected).rel}`}
              <iframe
                class="doc-frame"
                class:viewer-under={Boolean(heldHtml)}
                bind:this={iframeEl}
                title={(heldHtml ?? selected).name}
                onload={onIframeLoad}
              ></iframe>
            {/key}
          {/if}
          {#if isPdfHit(selected)}
            <PdfViewer
              src={viewUrl(selected.root_id, selected.rel)}
              overlay={Boolean(heldHtml)}
              scale={docZoom}
              onScale={onPdfScale}
              onZoomWheel={onDocumentWheel}
              reusePdfZoom={reusePdfZoom}
              commitPdfZoom={commitPdfZoom}
              onReady={onPdfReady}
              onSettled={onPdfSettled}
              onPageProgress={onPdfPageProgress}
              onApi={onPdfApi}
              onPdfFind={onPdfFindUpdate}
              onSearchLanded={onPdfSearchLanded}
              onOutlineReady={onPdfOutlineReady}
              onContentsSync={onPdfContentsSync}
              onMatchFractions={(info) => {
                if (!selected || !isPdfHit(selected)) return;
                if (info.layer === 'list') pdfListFractions = info.fractions;
                else pdfPageFractions = info.fractions;
                pdfMetrics = info.metrics;
              }}
              onBookmark={bookmarksReadOnly ? undefined : () => openBookmarkEditor()}
            />
          {/if}
        </div>
      {:else}
        <div class="empty viewer-empty">
          Click a document in the left pane to open it here.
        </div>
      {/if}
    </section>
  </main>
</div>

{#if helpOpen}
  <HelpDialog onClose={() => (helpOpen = false)} />
{/if}

{#if folderDialog}
  <div
    class="modal-backdrop"
    onclick={(e) => {
      if (e.currentTarget === e.target) folderDialog = false;
    }}
    role="presentation"
  >
    <div class="modal" role="dialog" aria-labelledby="set-root-title" use:autofocusFirst>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void applyRootFolder();
      }}
    >
      <h2 id="set-root-title">Add folder</h2>
      <p>Paste an absolute folder path. It is added to the current project; uncheck it in the menu to hide it from the tree and search.</p>
      <input
        type="text"
        bind:value={folderPath}
        placeholder="D:\Docs\html"
        aria-label="Root folder path"
        spellcheck="false"
      />
      {#if error}
        <div class="error">{error}</div>
      {/if}
      <div class="modal-actions">
        <button class="btn-ghost" type="button" onclick={() => (folderDialog = false)}>Cancel</button>
        <button class="btn" type="submit" disabled={settingFolder || !folderPath.trim()}>Add folder</button>
      </div>
    </form>
    </div>
  </div>
{/if}

{#if projectDialog}
  <div
    class="modal-backdrop"
    onclick={(e) => {
      if (e.currentTarget === e.target) {
        projectDialog = null;
        error = null;
      }
    }}
    role="presentation"
  >
    <div
      class="modal"
      role="dialog"
      aria-labelledby="project-dialog-title"
      use:autofocusFirst={{ select: projectDialog === 'rename' }}
    >
      <form
        onsubmit={(e) => {
          e.preventDefault();
          if (projectDialog === 'rename') void renameCurrentProject();
          else void createNamedProject();
        }}
      >
        <h2 id="project-dialog-title">{projectDialog === 'rename' ? 'Rename project' : 'New project'}</h2>
        <p>
          {projectDialog === 'rename'
            ? 'A project holds its own list of documentation folders.'
            : 'A project holds its own list of documentation folders. The first folder is optional.'}
        </p>
        <input
          type="text"
          bind:value={projectNameDraft}
          placeholder="Project name"
          aria-label="Project name"
          spellcheck="false"
        />
        {#if projectDialog === 'new'}
          <input
            type="text"
            bind:value={projectFolderDraft}
            placeholder="D:\Docs\html"
            aria-label="First folder"
            spellcheck="false"
          />
        {/if}
        {#if error}
          <div class="error">{error}</div>
        {/if}
        <div class="modal-actions">
          <button
            class="btn-ghost"
            type="button"
            onclick={() => {
              projectDialog = null;
              error = null;
            }}
          >Cancel</button>
          <button class="btn" type="submit" disabled={!projectNameDraft.trim()}>
            {projectDialog === 'rename' ? 'Rename' : 'Create'}
          </button>
        </div>
      </form>
    </div>
  </div>
{/if}

{#if projectMenu}
  <ProjectContextMenu
    x={projectMenu.x}
    y={projectMenu.y}
    name={projectMenu.name}
    onRename={() => {
      projectActionSlug = projectMenu?.slug || null;
      projectNameDraft = projectMenu?.name || '';
      projectFolderDraft = '';
      projectMenu = null;
      error = null;
      projectDialog = 'rename';
    }}
    onDelete={() => {
      const slug = projectMenu?.slug;
      if (slug) void deleteNamedProject(slug);
    }}
    onClose={() => {
      projectMenu = null;
    }}
  />
{/if}

{#if docMenu}
  <BookmarkContextMenu
    x={docMenu.x}
    y={docMenu.y}
    canCopy={Boolean(docMenu.text || docMenu.image)}
    canBookmark={!bookmarksReadOnly}
    onCopy={copyHtmlSelection}
    onBookmark={() => {
      const range = docMenu?.range ?? null;
      docMenu = null;
      openBookmarkEditor(range);
    }}
    onClose={() => {
      docMenu = null;
    }}
  />
{/if}

{#if selectionButton && !bookmarksReadOnly}
  <button
    class="bookmark-selection-btn"
    type="button"
    style={`left:${selectionButton.x}px;top:${selectionButton.y}px`}
    onmousedown={(e) => e.preventDefault()}
    onclick={() => {
      const range = selectionButton?.range ?? null;
      selectionButton = null;
      openBookmarkEditor(range);
    }}
  >Bookmark this</button>
{/if}

{#if bookmarkNotice}
  <div class="bookmark-notice" role="status">{bookmarkNotice}</div>
{/if}

{#if bookmarkEditor}
  <BookmarkEditor
    title={bookmarkEditor.mode === 'new' ? (bookmarkEditor.kind === 'passage' ? 'Bookmark passage' : 'Bookmark this spot') : 'Edit bookmark'}
    quote={bookmarkEditor.quote}
    label={bookmarkEditor.label}
    note={bookmarkEditor.note}
    tags={bookmarkEditor.tags}
    suggestions={bookmarkTags}
    canDelete={bookmarkEditor.mode === 'edit'}
    error={bookmarkError}
    onSave={saveBookmarkEditor}
    onDelete={() => {
      const ed = bookmarkEditor;
      if (ed?.id) void deleteBookmark({ id: ed.id, label: ed.label });
    }}
    onCancel={() => {
      bookmarkEditor = null;
    }}
  />
{/if}

{#if pathMenu}
  <PathContextMenu
    x={pathMenu.x}
    y={pathMenu.y}
    full={pathMenu.full}
    rel={pathMenu.rel}
    file={pathMenu.file}
    onLaunch={() => void launchMenuFile()}
    onReveal={pathMenu.rootId ? () => void revealMenuPath() : undefined}
    onClose={() => {
      pathMenu = null;
    }}
  />
{/if}
