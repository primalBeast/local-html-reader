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
