/**
 * Scrollbar tick marks for in-document search.
 * Native scrollbars cannot draw ticks, so the viewer paints a pointer-events:none
 * track from these fractions. Fractions are 0 at the top of the document and 1 at the bottom.
 */

export const LIST_MARKER_COLOR = '#ff9f1a';
export const PAGE_MARKER_COLOR = '#4dabf7';
export const MARKER_TRACK_PX = 15;
export const MARKER_TICK_PX = 2;
export const MARKER_BUCKET_PX = 2;

export type MarkerLane = { x: number; width: number };

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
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
 * within that page's text. Unmeasured pages fall back to the middle of the page slot.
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
  const within = textLength > 0 ? clamp01(offset / textLength) : 0;
  return clamp01((pageTop + within * pageHeight) / scrollHeight);
}

/**
 * Collapse fractions that land in the same `bucketPx` row of `trackHeight`.
 * A few thousand hits then paint as at most one tick per bucket.
 */
export function binFractions(
  fractions: readonly number[],
  trackHeight: number,
  bucketPx = MARKER_BUCKET_PX,
): number[] {
  if (!(trackHeight > 0) || !(bucketPx > 0)) return [];
  const limit = Math.max(1, Math.ceil(trackHeight / bucketPx));
  const buckets = new Set<number>();
  for (const raw of fractions) {
    if (!Number.isFinite(raw)) continue;
    let bucket = Math.floor((clamp01(raw) * trackHeight) / bucketPx);
    if (bucket < 0) bucket = 0;
    if (bucket >= limit) bucket = limit - 1;
    buckets.add(bucket);
  }
  const out: number[] = [];
  for (const bucket of buckets) {
    out.push(clamp01((bucket * bucketPx + bucketPx / 2) / trackHeight));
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
