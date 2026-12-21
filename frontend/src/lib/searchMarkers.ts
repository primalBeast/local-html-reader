/**
 * Scrollbar tick marks for in-document search.
 * Native scrollbars cannot draw ticks, so the viewer paints a pointer-events:none
 * track from these fractions. Fractions are 0 at the top of the document and 1 at the bottom.
 * Tick Y follows the scrollbar thumb: linear when the thumb is proportional, and
 * the clamped thumb's centre when a long document forces the minimum thumb size.
 */

export const LIST_MARKER_COLOR = '#ff9f1a';
export const PAGE_MARKER_COLOR = '#4dabf7';
export const MARKER_TRACK_PX = 15;
/** Overlay scrollbars take no layout width, so the tick lane is a fixed strip. */
export const OVERLAY_TRACK_PX = 12;
/** Classic scrollbars clamp the thumb to this length (Windows/Linux steppers). */
export const CLASSIC_MIN_THUMB_PX = 32;
export const MARKER_TICK_PX = 2;
export const MARKER_BUCKET_PX = 2;

export type MarkerLane = { x: number; width: number };

/** Scrollport numbers the tick track needs in order to share the thumb's travel. */
export type ScrollbarMetrics = {
  scrollHeight: number;
  clientHeight: number;
  scrollbarWidth: number;
  horizontalScrollbarHeight: number;
  hasVerticalScrollbar: boolean;
};

/** Where the tick canvas sits on the scrollport's border box. */
export type MarkerTrackBox = {
  visible: boolean;
  right: number;
  width: number;
  top: number;
  bottom: number;
};

/** Scroll geometry passed into bucketing so ticks share a row in thumb space. */
export type TrackGeometry = {
  scrollHeight: number;
  clientHeight: number;
  minThumbPx: number;
};

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function emptyScrollbarMetrics(): ScrollbarMetrics {
  return {
    scrollHeight: 0,
    clientHeight: 0,
    scrollbarWidth: 0,
    horizontalScrollbarHeight: 0,
    hasVerticalScrollbar: false,
  };
}

/** `hasVerticalScrollbar` is the same +1px gate the track uses to hide itself. */
export function scrollbarMetrics(
  scrollHeight: number,
  clientHeight: number,
  scrollbarWidth: number,
  horizontalScrollbarHeight: number,
): ScrollbarMetrics {
  const scroll = Number.isFinite(scrollHeight) ? scrollHeight : 0;
  const client = Number.isFinite(clientHeight) ? clientHeight : 0;
  return {
    scrollHeight: scroll,
    clientHeight: client,
    scrollbarWidth: Number.isFinite(scrollbarWidth) ? Math.max(0, scrollbarWidth) : 0,
    horizontalScrollbarHeight: Number.isFinite(horizontalScrollbarHeight)
      ? Math.max(0, horizontalScrollbarHeight)
      : 0,
    hasVerticalScrollbar: scroll > client + 1,
  };
}

/**
 * Scrollbar thickness in outer (visual) pixels under HTML `zoom`.
 *
 * Chromium reports `frame.clientWidth` / `frame.clientHeight` in outer pixels.
 * `documentElement.client*` depends on the document mode:
 * - `CSS1Compat` (standards): client size stays in unzoomed viewport pixels, so
 *   `frame - doc` is already the scrollbar in outer pixels.
 * - `BackCompat` (quirks): client size is `(outer - scrollbar) / zoom`, so the
 *   scrollbar is `frame - doc * zoom`.
 * An inner overflow box is `(offset - client) * zoom` in both modes. `zoom` must be
 * finite and greater than 0; anything else is treated as 1.
 * Callers leave `scrollHeight` and `clientHeight` in that same CSS space — the ratio
 * does not change with zoom.
 */
export function zoomedScrollbarSize(
  input:
    | {
        kind: 'window';
        zoom: number;
        /** `Document.compatMode`. Only `BackCompat` scales `doc` client size by zoom. */
        compatMode: string;
        frameClientWidth: number;
        frameClientHeight: number;
        docClientWidth: number;
        docClientHeight: number;
      }
    | {
        kind: 'inner';
        zoom: number;
        offsetWidth: number;
        offsetHeight: number;
        clientWidth: number;
        clientHeight: number;
      },
): { scrollbarWidth: number; horizontalScrollbarHeight: number } {
  const zoom = Number.isFinite(input.zoom) && input.zoom > 0 ? input.zoom : 1;
  if (input.kind === 'window') {
    const scale = input.compatMode === 'BackCompat' ? zoom : 1;
    return {
      scrollbarWidth: Math.max(0, Math.round(input.frameClientWidth - input.docClientWidth * scale)),
      horizontalScrollbarHeight: Math.max(0, Math.round(input.frameClientHeight - input.docClientHeight * scale)),
    };
  }
  return {
    scrollbarWidth: Math.max(0, Math.round((input.offsetWidth - input.clientWidth) * zoom)),
    horizontalScrollbarHeight: Math.max(0, Math.round((input.offsetHeight - input.clientHeight) * zoom)),
  };
}

/**
 * Classic scrollbars (layout width > 0) inset the thumb travel by the square
 * stepper buttons and the horizontal-scrollbar corner. Overlay scrollbars
 * (width 0) use a 12px lane flush with the scrollport.
 */
export function markerTrackBox(metrics: ScrollbarMetrics | null | undefined): MarkerTrackBox {
  const hidden: MarkerTrackBox = { visible: false, right: 0, width: 0, top: 0, bottom: 0 };
  if (!metrics || !metrics.hasVerticalScrollbar) return hidden;
  const scrollHeight = metrics.scrollHeight;
  const clientHeight = metrics.clientHeight;
  if (!Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight) || !(scrollHeight > clientHeight + 1)) {
    return hidden;
  }
  const sbW = Number.isFinite(metrics.scrollbarWidth) ? Math.max(0, metrics.scrollbarWidth) : 0;
  const horiz = Number.isFinite(metrics.horizontalScrollbarHeight)
    ? Math.max(0, metrics.horizontalScrollbarHeight)
    : 0;
  if (sbW > 0) {
    return { visible: true, right: 0, width: sbW, top: sbW, bottom: sbW + horiz };
  }
  return { visible: true, right: 0, width: OVERLAY_TRACK_PX, top: 0, bottom: 0 };
}

/** Minimum thumb length. Overlay scrollbars are not clamped. */
export function minThumbForScrollbar(scrollbarWidth: number): number {
  return Number.isFinite(scrollbarWidth) && scrollbarWidth > 0 ? CLASSIC_MIN_THUMB_PX : 0;
}

/**
 * Y of the thumb centre for a document fraction, in the thumb's travel.
 * Unclamped (proportional) thumbs sit at `fraction * trackHeight`.
 * Clamped thumbs use the scroll offset that centres that fraction in the viewport.
 * Returns 0 when the scrollport or the track has no usable length.
 */
export function fractionToTrackY(
  fraction: number,
  trackHeight: number,
  scrollHeight: number,
  clientHeight: number,
  minThumbPx: number,
): number {
  if (!(trackHeight > 0) || !(scrollHeight > 0) || !(clientHeight > 0)) return 0;
  const f = clamp01(fraction);
  const rawThumb = trackHeight * (clientHeight / scrollHeight);
  const minThumb = Number.isFinite(minThumbPx) && minThumbPx > 0 ? minThumbPx : 0;
  if (minThumb === 0 || rawThumb >= minThumb) return f * trackHeight;
  const maxScroll = scrollHeight - clientHeight;
  const travel = trackHeight - minThumb;
  if (!(maxScroll > 0) || !(travel > 0)) return f * trackHeight;
  const docY = f * scrollHeight;
  let scrollTop = docY - clientHeight / 2;
  if (scrollTop < 0) scrollTop = 0;
  else if (scrollTop > maxScroll) scrollTop = maxScroll;
  return minThumb / 2 + (scrollTop / maxScroll) * travel;
}

/**
 * Document fraction whose thumb centre is `y`. Inverse of {@link fractionToTrackY}
 * inside the thumb's real travel, so a bucket centre round-trips back to that pixel.
 */
function trackYToFraction(
  y: number,
  trackHeight: number,
  scrollHeight: number,
  clientHeight: number,
  minThumbPx: number,
): number {
  if (!(trackHeight > 0) || !(scrollHeight > 0)) return 0;
  const rawThumb = clientHeight > 0 ? trackHeight * (clientHeight / scrollHeight) : trackHeight;
  const minThumb = Number.isFinite(minThumbPx) && minThumbPx > 0 ? minThumbPx : 0;
  if (minThumb === 0 || !(clientHeight > 0) || rawThumb >= minThumb) return clamp01(y / trackHeight);
  const maxScroll = scrollHeight - clientHeight;
  const travel = trackHeight - minThumb;
  if (!(maxScroll > 0) || !(travel > 0)) return clamp01(y / trackHeight);
  let scrollTop = ((y - minThumb / 2) / travel) * maxScroll;
  if (scrollTop < 0) scrollTop = 0;
  else if (scrollTop > maxScroll) scrollTop = maxScroll;
  return clamp01((scrollTop + clientHeight / 2) / scrollHeight);
}

/**
 * Normalized Y of an HTML hit.
 * `(markTop + scrollY) / max(documentElement.scrollHeight, body.scrollHeight, 1)`.
 */
export function documentMarkFraction(
  markTop: number,
  scrollY: number,
  docScrollHeight: number,
  bodyScrollHeight: number,
): number {
  const height = Math.max(docScrollHeight || 0, bodyScrollHeight || 0, 1);
  const top = Number.isFinite(markTop) ? markTop : 0;
  const scroll = Number.isFinite(scrollY) ? scrollY : 0;
  return clamp01((top + scroll) / height);
}

/**
 * Document fraction of an HTML mark.
 * `getBoundingClientRect` is visual pixels (CSS `zoom` on the document element).
 * `scrollTop` / `scrollHeight` are CSS pixels, and the visual-to-CSS ratio is the
 * live zoom (the same ratio `docZoom` probes: at 50% zoom, 100 scroll units move
 * 50 visual px). The mark's vertical midpoint is the point that should sit on the thumb.
 */
export function htmlMarkFraction(input: {
  rectTop: number;
  rectHeight: number;
  containerTop: number;
  scrollTop: number;
  scrollHeight: number;
  zoom: number;
}): number {
  const rectTop = Number.isFinite(input.rectTop) ? input.rectTop : 0;
  const rectHeight = Number.isFinite(input.rectHeight) ? input.rectHeight : 0;
  const origin = Number.isFinite(input.containerTop) ? input.containerTop : 0;
  const visualDelta = rectTop + rectHeight / 2 - origin;
  const zoom = Number.isFinite(input.zoom) && input.zoom > 0 ? input.zoom : 1;
  const scrollHeight = Number.isFinite(input.scrollHeight) ? input.scrollHeight : 0;
  return documentMarkFraction(visualDelta / zoom, input.scrollTop, scrollHeight, 0);
}

/** Character offset stored by PDFFindController for one match. */
export function matchCharOffset(match: unknown): number {
  if (typeof match === 'number' && Number.isFinite(match)) return Math.max(0, match);
  if (match && typeof match === 'object') {
    const index = (match as { index?: unknown }).index;
    if (typeof index === 'number' && Number.isFinite(index)) return Math.max(0, index);
  }
  return 0;
}

/**
 * Normalized Y of one PDF match.
 * Measured pages use the page box inside the scroller plus the character offset
 * within that page's text. A page with no text uses its vertical middle.
 * Unmeasured pages fall back to the middle of the page slot.
 */
export function pdfMatchYFraction(input: {
  pageTop: number | null;
  pageHeight: number | null;
  charOffset: number;
  textLength: number;
  scrollHeight: number;
  pageIdx: number;
  numPages: number;
}): number {
  const pages = Math.max(1, Math.floor(input.numPages) || 1);
  const pageIdx = Number.isFinite(input.pageIdx) ? Math.max(0, input.pageIdx) : 0;
  const fallback = clamp01((pageIdx + 0.5) / pages);
  const pageTop = input.pageTop;
  const pageHeight = input.pageHeight;
  const scrollHeight = input.scrollHeight;
  const measured =
    pageTop != null &&
    pageHeight != null &&
    Number.isFinite(pageTop) &&
    Number.isFinite(pageHeight) &&
    pageHeight > 0 &&
    Number.isFinite(scrollHeight) &&
    scrollHeight > 0;
  if (!measured || pageTop == null || pageHeight == null) return fallback;
  const textLength = input.textLength > 0 && Number.isFinite(input.textLength) ? input.textLength : 0;
  const offset = Number.isFinite(input.charOffset) ? Math.max(0, input.charOffset) : 0;
  const within = textLength > 0 ? clamp01(offset / textLength) : 0.5;
  return clamp01((pageTop + within * pageHeight) / scrollHeight);
}

/**
 * Collapse fractions that land in the same `bucketPx` row of `trackHeight`.
 * Rows are thumb-travel pixels when `geometry` is set, so a clamped long-document
 * thumb still dedupes ticks that share a grabber position. Without geometry the
 * map is linear (`y = fraction * trackHeight`), which matches a proportional thumb.
 * A few thousand hits then paint as at most one tick per bucket.
 */
export function binFractions(
  fractions: readonly number[],
  trackHeight: number,
  bucketPx = MARKER_BUCKET_PX,
  geometry?: TrackGeometry | null,
): number[] {
  if (!(trackHeight > 0) || !(bucketPx > 0)) return [];
  const limit = Math.max(1, Math.ceil(trackHeight / bucketPx));
  const scrollHeight = geometry?.scrollHeight ?? 0;
  const clientHeight = geometry?.clientHeight ?? 0;
  const minThumbPx = geometry?.minThumbPx ?? 0;
  const useGeometry = geometry != null && scrollHeight > 0 && clientHeight > 0;
  const yOf = (fraction: number): number => {
    if (!useGeometry) return clamp01(fraction) * trackHeight;
    return fractionToTrackY(fraction, trackHeight, scrollHeight, clientHeight, minThumbPx);
  };
  const fractionOfY = (y: number): number => {
    if (!useGeometry) return clamp01(y / trackHeight);
    return trackYToFraction(y, trackHeight, scrollHeight, clientHeight, minThumbPx);
  };
  const buckets = new Set<number>();
  for (const raw of fractions) {
    if (!Number.isFinite(raw)) continue;
    let bucket = Math.floor(yOf(raw) / bucketPx);
    if (bucket < 0) bucket = 0;
    if (bucket >= limit) bucket = limit - 1;
    buckets.add(bucket);
  }
  const out: number[] = [];
  for (const bucket of buckets) {
    out.push(fractionOfY(bucket * bucketPx + bucketPx / 2));
  }
  out.sort((a, b) => a - b);
  return out;
}

/**
 * Left-pane hits are orange, right-pane hits are blue.
 * Both layers share the track as two non-overlapping halves. One layer uses the full width.
 */
export function markerLanes(hasList: boolean, hasPage: boolean): {
  list: MarkerLane | null;
  page: MarkerLane | null;
} {
  if (hasList && hasPage) {
    return { list: { x: 0, width: 0.5 }, page: { x: 0.5, width: 0.5 } };
  }
  if (hasList) return { list: { x: 0, width: 1 }, page: null };
  if (hasPage) return { list: null, page: { x: 0, width: 1 } };
  return { list: null, page: null };
}

/**
 * Table of Contents blocks are omitted from scrollbar ticks only.
 * In-document highlights and x/n navigation still see those matches.
 *
 * A hit is in a TOC when the element or one of its ancestors is a TOC block.
 * `<html>` and `<body>` are never TOC blocks. `<main>`, `<article>`, and any
 * element that contains a `<main>` or `<article>` are never TOC blocks either,
 * even when a class or label looks like a TOC — so a page wrapper cannot wipe
 * out body markers. A normal content `<section>` is left alone unless that
 * section itself is the TOC block (explicit landmark, or a wrapper whose only
 * content is the heading plus its anchor list).
 */

const TOC_EXACT_ID_OR_CLASS = new Set([
  'toc',
  'table-of-contents',
  'tableofcontents',
  'table_of_contents',
  'text-table-of-contents',
  'toctree-wrapper',
  'sphinxsidebar',
  'md-sidebar--secondary',
  'md-nav--secondary',
]);

/** Heading + list heuristics never swallow these document roots. */
const TOC_HEURISTIC_SKIP = new Set(['HTML', 'BODY', 'MAIN', 'ARTICLE']);

const TOC_WRAPPER_TAGS = new Set(['SECTION', 'DIV', 'DETAILS', 'ASIDE', 'NAV']);

const TOC_PHRASE = /\btable\s+of\s+contents\b/i;

/**
 * Layout flags on a page shell (`has-toc`, `toc-open`, …). They are not a
 * TOC landmark. Hyphen, underscore, and camelCase forms normalize together.
 */
const TOC_LAYOUT_STATE = new Set([
  'has-toc',
  'with-toc',
  'no-toc',
  'without-toc',
  'show-toc',
  'hide-toc',
  'toc-open',
  'toc-closed',
  'toc-enabled',
  'toc-disabled',
  'toc-visible',
  'toc-hidden',
]);

function tagOf(el: Element): string {
  return el.tagName.toUpperCase();
}

function normalizeWs(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function textIsExactTocTitle(text: string): boolean {
  const norm = normalizeWs(text).toLowerCase();
  return norm === 'table of contents' || norm === 'contents';
}

/** ARIA names: the phrase "table of contents", or the exact word "contents". */
function ariaTextIndicatesToc(text: string): boolean {
  if (TOC_PHRASE.test(text)) return true;
  return normalizeWs(text).toLowerCase() === 'contents';
}

/** `has-toc` / `has_toc` / `hasToc` — a page-layout flag, not a TOC name. */
function isTocLayoutState(value: string): boolean {
  const norm = value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase();
  return TOC_LAYOUT_STATE.has(norm);
}

/** Token match: `toc` inside `stock` / `protocol` is not a token. */
function tokensSignalToc(value: string): boolean {
  if (isTocLayoutState(value)) return false;
  const tokens = value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === 'toc' || token === 'toctree' || token === 'tableofcontents') return true;
    if (token === 'table' && tokens[i + 1] === 'of' && tokens[i + 2] === 'contents') return true;
  }
  return false;
}

function idOrClassValueIndicatesToc(raw: string): boolean {
  if (isTocLayoutState(raw)) return false;
  const lower = raw.toLowerCase();
  return TOC_EXACT_ID_OR_CLASS.has(lower) || tokensSignalToc(lower);
}

function idOrClassIndicatesToc(el: Element): boolean {
  const id = el.getAttribute('id');
  if (id && idOrClassValueIndicatesToc(id)) return true;
  const classes = el.classList;
  if (!classes) return false;
  for (let i = 0; i < classes.length; i++) {
    if (idOrClassValueIndicatesToc(classes[i])) return true;
  }
  return false;
}

function hasRole(el: Element, role: string): boolean {
  const raw = el.getAttribute('role');
  if (!raw) return false;
  return raw.toLowerCase().split(/\s+/).includes(role);
}

function hasMdTocComponent(el: Element): boolean {
  const value = el.getAttribute('data-md-component');
  return value != null && value.trim().toLowerCase() === 'toc';
}

function hasEpubTocType(el: Element): boolean {
  const value = el.getAttribute('epub:type');
  if (!value) return false;
  return value.toLowerCase().split(/\s+/).includes('toc');
}

function ariaIndicatesToc(el: Element): boolean {
  const label = el.getAttribute('aria-label');
  if (label && ariaTextIndicatesToc(label)) return true;
  const labelledby = el.getAttribute('aria-labelledby');
  if (!labelledby) return false;
  const doc = el.ownerDocument;
  if (!doc) return false;
  const parts: string[] = [];
  for (const id of labelledby.trim().split(/\s+/)) {
    if (!id) continue;
    const ref = doc.getElementById(id);
    if (ref) parts.push(ref.textContent || '');
  }
  return parts.length > 0 && ariaTextIndicatesToc(parts.join(' '));
}

function hasClassToken(el: Element, name: string): boolean {
  const want = name.toLowerCase();
  const classes = el.classList;
  if (!classes) return false;
  for (let i = 0; i < classes.length; i++) {
    if (classes[i].toLowerCase() === want) return true;
  }
  return false;
}

function isTocHeading(el: Element): boolean {
  const tag = tagOf(el);
  const heading = /^H[1-6]$/.test(tag) || tag === 'SUMMARY' || hasClassToken(el, 'toc-title');
  if (!heading) return false;
  return textIsExactTocTitle(el.textContent || '');
}

/** The element itself, or a single wrapper whose only child is a TOC heading. */
function tocHeadingOf(el: Element): Element | null {
  if (isTocHeading(el)) return el;
  const kids = significantChildren(el);
  if (kids.length !== 1) return null;
  const only = kids[0];
  if (!isTocHeading(only)) return null;
  if (normalizeWs(el.textContent || '') !== normalizeWs(only.textContent || '')) return null;
  return only;
}

function isIgnorableChild(el: Element): boolean {
  const tag = tagOf(el);
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'LINK' || tag === 'META') {
    return true;
  }
  if (tag === 'BR' || tag === 'HR') return true;
  return !(el.textContent || '').replace(/\u00a0/g, ' ').trim();
}

function significantChildren(el: Element): Element[] {
  const out: Element[] = [];
  for (const kid of el.children) {
    if (!isIgnorableChild(kid)) out.push(kid);
  }
  return out;
}

function isHashHref(href: string): boolean {
  const bare = href.trim();
  return bare.length > 1 && bare.startsWith('#') && !/\s/.test(bare);
}

/** A `ul`/`ol` whose links are in-page `#anchor`s (strict majority). */
function isAnchorLinkList(el: Element): boolean {
  const tag = tagOf(el);
  if (tag !== 'UL' && tag !== 'OL') return false;
  const links = el.querySelectorAll('a[href]');
  if (links.length === 0) return false;
  let hash = 0;
  for (const link of links) {
    const href = link.getAttribute('href') || '';
    if (isHashHref(href)) hash++;
  }
  return hash >= 1 && hash * 2 > links.length;
}

/** Element whose only content is one or more anchor lists, possibly wrapped once. */
function isPureListWrapper(el: Element, depth = 0): boolean {
  if (isAnchorLinkList(el)) return true;
  if (depth > 3) return false;
  if (!TOC_WRAPPER_TAGS.has(tagOf(el))) return false;
  let found = false;
  let count = 0;
  for (const kid of el.children) {
    if (isIgnorableChild(kid)) continue;
    count++;
    if (count > 2) return false;
    if (isAnchorLinkList(kid) || isPureListWrapper(kid, depth + 1)) {
      found = true;
      continue;
    }
    return false;
  }
  return found;
}

function hasPrecedingTocHeading(el: Element): boolean {
  let prev = el.previousElementSibling;
  while (prev) {
    if (isIgnorableChild(prev)) {
      prev = prev.previousElementSibling;
      continue;
    }
    if (isAnchorLinkList(prev) || isPureListWrapper(prev)) {
      prev = prev.previousElementSibling;
      continue;
    }
    return tocHeadingOf(prev) != null;
  }
  return false;
}

function hasFollowingTocList(el: Element): boolean {
  let next = el.nextElementSibling;
  while (next) {
    if (isIgnorableChild(next)) {
      next = next.nextElementSibling;
      continue;
    }
    return isAnchorLinkList(next) || isPureListWrapper(next);
  }
  return false;
}

function isPairedTocList(el: Element): boolean {
  if (!hasPrecedingTocHeading(el)) return false;
  return isAnchorLinkList(el) || isPureListWrapper(el);
}

function isTocHeadingBlock(el: Element): boolean {
  if (tocHeadingOf(el) == null) return false;
  return hasFollowingTocList(el);
}

/**
 * A small wrapper whose direct content is a TOC heading plus an anchor list.
 * Extra paragraphs, headings, or sections keep this from matching, so a
 * normal chapter `<section>` that starts with a contents list stays included.
 */
function isDedicatedHeadingListToc(el: Element): boolean {
  const tag = tagOf(el);
  if (!TOC_WRAPPER_TAGS.has(tag)) return false;
  let heading = false;
  let list = false;
  let count = 0;
  for (const kid of el.children) {
    if (isIgnorableChild(kid)) continue;
    count++;
    if (count > 4) return false;
    if (!heading && tocHeadingOf(kid)) {
      heading = true;
      continue;
    }
    if (isAnchorLinkList(kid) || isPureListWrapper(kid)) {
      list = true;
      continue;
    }
    return false;
  }
  return heading && list;
}

function isTocBlock(el: Element): boolean {
  const tag = tagOf(el);
  if (tag === 'HTML' || tag === 'BODY') return false;
  // Page shells and document roots are never TOC blocks, even with a TOC-like
  // class or label. Descendants that are real TOC landmarks still match.
  if (tag === 'MAIN' || tag === 'ARTICLE' || el.querySelector('main, article') != null) return false;
  if (hasRole(el, 'doc-toc') || hasMdTocComponent(el) || hasEpubTocType(el)) return true;
  if (idOrClassIndicatesToc(el) || ariaIndicatesToc(el)) return true;
  if (TOC_HEURISTIC_SKIP.has(tag)) return false;
  if (isPairedTocList(el) || isTocHeadingBlock(el) || isDedicatedHeadingListToc(el)) return true;
  return false;
}

/** True when `node` sits inside a Table of Contents block (the block itself counts). */
export function isInsideTableOfContents(node: Node | null | undefined): boolean {
  if (!node) return false;
  let el: Element | null = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (el) {
    if (isTocBlock(el)) return true;
    el = el.parentElement;
  }
  return false;
}

/** Scrollbar-marker hits with Table of Contents matches removed. Order is preserved. */
export function filterBodyMarks<T extends Node>(marks: readonly T[]): T[] {
  return marks.filter((mark) => !isInsideTableOfContents(mark));
}
