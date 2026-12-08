/**
 * Bookmark anchors: capture a spot or passage, find it again after the document
 * changes, and decide how sure we are.
 *
 * Re-find order (approved spec): quote -> heading id -> heading text -> fraction / PDF page.
 *
 * Status rules:
 * - missing      the document is gone (the server reports this; never auto-deleted).
 * - exact        the quote was found (passage), or the bookmark has no searchable quote
 *                (spot, or any PDF bookmark) and the document is unchanged since it was saved,
 *                so the saved fraction / page is the same place.
 * - approximate  the quote was not found (or the document changed) but a heading landmark
 *                (id, then text) was; or only the fraction/page is left on an unchanged file.
 * - changed      the document was modified and only the fraction / PDF page is left.
 *
 * Automatic status updates only ever move a bookmark away from `exact`. Once it is
 * approximate or changed it stays that way until the user presses Confirm.
 */

export type BookmarkStatus = 'exact' | 'approximate' | 'changed' | 'missing';
export type BookmarkKind = 'spot' | 'passage';
export type FindMethod = 'quote' | 'heading_id' | 'heading_text' | 'fraction' | 'page' | 'none';

export type Anchor = {
  quote: string;
  prefix: string;
  suffix: string;
  heading_id: string;
  heading_text: string;
  /** Target top as a fraction of the document's scroll height (0..1). */
  fraction: number;
  page: number | null;
  page_fraction: number | null;
  /** File mtime (seconds) when the anchor was made, or when the quote was last found. */
  doc_mtime: number | null;
  /** File size in bytes at that same moment. */
  doc_size: number | null;
};

export const CONTEXT_CHARS = 32;
export const QUOTE_MAX = 2000;
export const HIGHLIGHT_NAME = 'lhr-bookmark';
const MARK_ATTR = 'data-lhr-bookmark';
const STYLE_ID = 'lhr-bookmark-style';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE']);

export function emptyAnchor(): Anchor {
  return {
    quote: '',
    prefix: '',
    suffix: '',
    heading_id: '',
    heading_text: '',
    fraction: 0,
    page: null,
    page_fraction: null,
    doc_mtime: null,
    doc_size: null,
  };
}

export function normalizeSpace(text: string): string {
  return text.replace(/\s+/g, ' ');
}

export function documentChanged(anchor: Pick<Anchor, 'doc_mtime'>, mtime: number | null | undefined): boolean {
  if (!anchor.doc_mtime || !mtime) return false;
  return Math.abs(anchor.doc_mtime - mtime) > 0.001;
}

// ---------------------------------------------------------------- pure text search

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Find the quote in normalised text. Several hits are told apart by how much of the
 * saved prefix/suffix matches, then by closeness to `hint` (a character index).
 */
export function findQuote(
  text: string,
  quote: string,
  prefix = '',
  suffix = '',
  hint: number | null = null,
): { start: number; end: number } | null {
  const q = normalizeSpace(quote).trim();
  if (!q) return null;
  let best: { start: number; score: number; dist: number } | null = null;
  let from = 0;
  let seen = 0;
  while (seen < 5000) {
    const at = text.indexOf(q, from);
    if (at < 0) break;
    seen++;
    const before = text.slice(Math.max(0, at - prefix.length), at);
    const after = text.slice(at + q.length, at + q.length + suffix.length);
    const score = commonSuffix(before, prefix) + commonPrefix(after, suffix);
    const dist = hint === null ? 0 : Math.abs(at - hint);
    if (!best || score > best.score || (score === best.score && dist < best.dist)) {
      best = { start: at, score, dist };
    }
    from = at + 1;
  }
  return best ? { start: best.start, end: best.start + q.length } : null;
}

export type ResolveFacts = {
  kind: BookmarkKind;
  anchor: Anchor;
  docExists: boolean;
  docChanged: boolean;
  /** False for PDFs: we do not search PDF text, the page is the anchor. */
  quoteSearchable: boolean;
  quoteFound: boolean;
  headingIdFound: boolean;
  headingTextFound: boolean;
  isPdf: boolean;
};

/** The single decision table for re-finding. Pure, so it is easy to test. */
export function decideResolution(f: ResolveFacts): { method: FindMethod; status: BookmarkStatus } {
  if (!f.docExists) return { method: 'none', status: 'missing' };
  const hasQuote = f.quoteSearchable && Boolean(f.anchor.quote.trim());
  if (hasQuote && f.quoteFound) return { method: 'quote', status: 'exact' };
  const fallback: FindMethod = f.isPdf && f.anchor.page ? 'page' : 'fraction';
  if (!hasQuote && !f.docChanged) return { method: fallback, status: 'exact' };
  if (f.headingIdFound) return { method: 'heading_id', status: 'approximate' };
  if (f.headingTextFound) return { method: 'heading_text', status: 'approximate' };
  return { method: fallback, status: f.docChanged ? 'changed' : 'approximate' };
}

/**
 * Status to store after opening. Only downgrades from exact happen on their own;
 * leaving approximate/changed needs the user's Confirm.
 */
export function nextStoredStatus(stored: BookmarkStatus, found: BookmarkStatus): BookmarkStatus {
  if (found === 'missing') return stored; // the server shows missing live; keep what we had
  if (stored === 'exact') return found;
  return stored;
}

function knownMtime(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return n;
}

function knownSize(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n) || n < 0) return null;
  return n;
}

function sameMtime(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a - b) <= 0.001;
}

/**
 * After the quote is found again, store the file's current mtime and size.
 * Returns null when nothing changed. Does not touch status: `changed` stays the
 * last-resort result of a later miss, not of a successful re-find.
 */
export function anchorAfterExactRefind(
  anchor: Anchor,
  found: { method: FindMethod; status: BookmarkStatus },
  docMtime: number | null,
  docSize: number | null,
): Anchor | null {
  if (found.method !== 'quote' || found.status !== 'exact') return null;
  const mtime = knownMtime(docMtime);
  const size = knownSize(docSize);
  if (sameMtime(knownMtime(anchor.doc_mtime), mtime) && knownSize(anchor.doc_size) === size) return null;
  return { ...anchor, doc_mtime: mtime, doc_size: size };
}

/** Permanent highlight only for passage bookmarks that are exact, both stored and as found now. */
export function shouldHighlight(
  kind: BookmarkKind,
  stored: BookmarkStatus,
  found: { method: FindMethod; status: BookmarkStatus },
): boolean {
  return kind === 'passage' && stored === 'exact' && found.status === 'exact' && found.method === 'quote';
}

// ---------------------------------------------------------------- DOM text index

export type TextIndex = {
  text: string;
  nodes: Text[];
  /** For each character of `text`: index into `nodes` and offset inside that node. */
  posNode: number[];
  posOffset: number[];
};

function skipped(node: Node): boolean {
  let el: Node | null = node.parentNode;
  while (el && el.nodeType === 1) {
    const e = el as Element;
    if (SKIP_TAGS.has(e.tagName.toUpperCase())) return true;
    el = el.parentNode;
  }
  return false;
}

export function buildTextIndex(root: Node): TextIndex {
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const out: TextIndex = { text: '', nodes: [], posNode: [], posOffset: [] };
  const parts: string[] = [];
  let lastSpace = true;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (!t.data || skipped(t)) continue;
    const idx = out.nodes.length;
    out.nodes.push(t);
    const data = t.data;
    for (let i = 0; i < data.length; i++) {
      const ch = data[i];
      const space = /\s/.test(ch);
      if (space && lastSpace) continue;
      parts.push(space ? ' ' : ch);
      out.posNode.push(idx);
      out.posOffset.push(i);
      lastSpace = space;
    }
  }
  out.text = parts.join('');
  return out;
}

export function rangeFromIndex(index: TextIndex, start: number, end: number): Range | null {
  if (start < 0 || end > index.text.length || end <= start || !index.nodes.length) return null;
  const first = index.nodes[index.posNode[start]];
  const last = index.nodes[index.posNode[end - 1]];
  const range = first.ownerDocument.createRange();
  range.setStart(first, index.posOffset[start]);
  range.setEnd(last, index.posOffset[end - 1] + 1);
  return range;
}

/** First index position at or after a DOM boundary point. */
export function textPosAt(index: TextIndex, container: Node, offset: number): number {
  const doc = container.ownerDocument ?? (container as Document);
  const probe = doc.createRange();
  probe.setStart(container, offset);
  probe.collapse(true);
  let lo = 0;
  let hi = index.text.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const node = index.nodes[index.posNode[mid]];
    let cmp: number;
    try {
      cmp = probe.comparePoint(node, index.posOffset[mid]);
    } catch {
      cmp = 1;
    }
    if (cmp < 0) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const HEADINGS = 'h1,h2,h3,h4,h5,h6';

function headingId(h: Element): string {
  if (h.id) return h.id;
  const inner = h.querySelector('[id], a[name]');
  if (inner) return inner.id || inner.getAttribute('name') || '';
  return '';
}

/** Last heading that starts before the boundary point. */
export function headingBefore(doc: Document, container: Node, offset: number): Element | null {
  const probe = doc.createRange();
  probe.setStart(container, offset);
  probe.collapse(true);
  let found: Element | null = null;
  for (const h of Array.from(doc.querySelectorAll(HEADINGS))) {
    let cmp: number;
    try {
      cmp = probe.comparePoint(h, 0);
    } catch {
      continue;
    }
    if (cmp <= 0) found = h;
    else break;
  }
  return found;
}

function scroller(doc: Document): Element {
  return doc.scrollingElement ?? doc.documentElement;
}

/** Top of a client rect as a fraction of the document height. */
function fractionOfTop(doc: Document, clientTop: number): number {
  const s = scroller(doc);
  const h = s.scrollHeight || 1;
  return clamp01((s.scrollTop + clientTop) / h);
}

/** Client top of a range or element; 0 where the engine has no layout (tests). */
function rectTop(target: Range | Element): number {
  return typeof target.getBoundingClientRect === 'function' ? target.getBoundingClientRect().top : 0;
}

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Anchor for a selected passage. Null when the selection has no readable text. */
export function anchorFromRange(doc: Document, range: Range, docMtime: number | null): Anchor | null {
  const body = doc.body ?? doc.documentElement;
  const index = buildTextIndex(body);
  const start = textPosAt(index, range.startContainer, range.startOffset);
  let end = textPosAt(index, range.endContainer, range.endOffset);
  let quote = index.text.slice(start, end);
  const lead = quote.length - quote.trimStart().length;
  quote = quote.trim();
  if (!quote) return null;
  const qStart = start + lead;
  if (quote.length > QUOTE_MAX) quote = quote.slice(0, QUOTE_MAX);
  end = qStart + quote.length;
  const h = headingBefore(doc, range.startContainer, range.startOffset);
  return {
    quote,
    prefix: index.text.slice(Math.max(0, qStart - CONTEXT_CHARS), qStart),
    suffix: index.text.slice(end, end + CONTEXT_CHARS),
    heading_id: h ? headingId(h) : '',
    heading_text: h ? normalizeSpace(h.textContent || '').trim().slice(0, 300) : '',
    fraction: fractionOfTop(doc, rectTop(range)),
    page: null,
    page_fraction: null,
    doc_mtime: docMtime,
    doc_size: null,
  };
}

const VIEWPORT_QUOTE_CHARS = 80;

/** Rects of one character (or a whole text node when `end` is omitted), or null with no layout. */
function charRects(node: Text, start: number, end: number): DOMRect[] | null {
  const doc = node.ownerDocument;
  if (!doc || typeof doc.createRange !== 'function') return null;
  const r = doc.createRange();
  try {
    r.setStart(node, start);
    r.setEnd(node, end);
  } catch {
    return null;
  }
  if (typeof r.getClientRects !== 'function') return null;
  const list = Array.from(r.getClientRects()).filter((x) => x.width > 0 || x.height > 0);
  return list.length ? list : null;
}

const VIEW_TOP = 4;

/**
 * Index into the page text of the first character whose line reaches the top of the
 * viewport. Text nodes are in reading order, so their tops only grow: binary search.
 * Null when the engine has no layout (tests), so the caller falls back to the fraction.
 */
function firstVisibleTextPos(index: TextIndex): number | null {
  const n = index.nodes.length;
  if (!n) return null;
  const bottomOf = (i: number): number | null => {
    const len = index.nodes[i].data.length;
    const rects = len ? charRects(index.nodes[i], 0, len) : null;
    return rects ? Math.max(...rects.map((r) => r.bottom)) : null;
  };
  let lo = 0;
  let hi = n - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    // A node without layout (hidden) says nothing; look at the next one that has some.
    let probe = mid;
    let bottom = bottomOf(probe);
    while (bottom === null && probe < hi) bottom = bottomOf(++probe);
    if (bottom === null) {
      hi = mid - 1;
      continue;
    }
    if (bottom > VIEW_TOP) {
      found = probe;
      hi = mid - 1;
    } else {
      lo = probe + 1;
    }
  }
  if (found < 0) return null;
  const node = index.nodes[found];
  // Inside a long paragraph, find the first character whose bottom is on screen.
  let from = 0;
  let to = node.data.length;
  while (from < to) {
    const mid = (from + to) >> 1;
    const rects = charRects(node, mid, mid + 1);
    if (rects && Math.max(...rects.map((r) => r.bottom)) > VIEW_TOP) to = mid;
    else from = mid + 1;
  }
  const offset = Math.min(from, Math.max(0, node.data.length - 1));
  const pos = index.posNode.findIndex((p, i) => p === found && index.posOffset[i] >= offset);
  return pos >= 0 ? pos : null;
}

function fractionTextPos(index: TextIndex, fraction: number): number {
  if (!index.text.length) return 0;
  const at = Math.round(clamp01(fraction) * index.text.length);
  return Math.min(index.text.length - 1, Math.max(0, at));
}

function quoteFrom(index: TextIndex, start: number): { start: number; quote: string } {
  let s = Math.max(0, Math.min(start, index.text.length));
  while (s < index.text.length && index.text[s] === ' ') s++;
  if (s >= index.text.length) {
    const end = index.text.trimEnd().length;
    const quote = index.text.slice(Math.max(0, end - VIEWPORT_QUOTE_CHARS), end).trim();
    const qStart = quote ? index.text.lastIndexOf(quote, end) : end;
    return { start: qStart < 0 ? Math.max(0, end - quote.length) : qStart, quote };
  }
  return { start: s, quote: index.text.slice(s, s + VIEWPORT_QUOTE_CHARS).replace(/\s+$/, '') };
}

/**
 * Anchor for the current reading spot. The quote is text at the top of the
 * viewport (found by layout when the engine has it, otherwise the same fraction
 * of the text). Prefix, suffix and the heading before it travel with it.
 */
export function anchorFromViewport(doc: Document, docMtime: number | null): Anchor {
  const s = scroller(doc);
  const fraction = clamp01(s.scrollTop / (s.scrollHeight || 1));
  const index = buildTextIndex(doc.body ?? doc.documentElement);
  if (!index.text) return { ...emptyAnchor(), fraction, doc_mtime: docMtime };
  const picked = quoteFrom(index, firstVisibleTextPos(index) ?? fractionTextPos(index, fraction));
  const qStart = picked.start;
  const quote = picked.quote;
  const pos = Math.min(qStart, index.text.length - 1);
  const node = index.nodes[index.posNode[pos]];
  const heading = node ? headingBefore(doc, node, index.posOffset[pos] ?? 0) : null;
  return {
    ...emptyAnchor(),
    quote,
    prefix: index.text.slice(Math.max(0, qStart - CONTEXT_CHARS), qStart),
    suffix: index.text.slice(qStart + quote.length, qStart + quote.length + CONTEXT_CHARS),
    heading_id: heading ? headingId(heading) : '',
    heading_text: heading ? normalizeSpace(heading.textContent || '').trim().slice(0, 300) : '',
    fraction,
    doc_mtime: docMtime,
  };
}

function findHeadingById(doc: Document, id: string): Element | null {
  if (!id) return null;
  const byId = doc.getElementById(id);
  if (byId) return byId;
  try {
    return doc.querySelector(`a[name="${CSS.escape(id)}"]`);
  } catch {
    return null;
  }
}

function findHeadingByText(doc: Document, text: string): Element | null {
  const want = normalizeSpace(text).trim().toLowerCase();
  if (!want) return null;
  for (const h of Array.from(doc.querySelectorAll(HEADINGS))) {
    if (normalizeSpace(h.textContent || '').trim().toLowerCase() === want) return h;
  }
  return null;
}

export type HtmlResolution = {
  method: FindMethod;
  status: BookmarkStatus;
  range: Range | null;
  element: Element | null;
  fraction: number;
};

export function resolveInDocument(
  doc: Document,
  kind: BookmarkKind,
  anchor: Anchor,
  docMtime: number | null,
  index?: TextIndex,
): HtmlResolution {
  const docChanged = documentChanged(anchor, docMtime);
  let range: Range | null = null;
  if (anchor.quote.trim()) {
    const idx = index ?? buildTextIndex(doc.body ?? doc.documentElement);
    const hint = Math.round(anchor.fraction * idx.text.length);
    const hit = findQuote(idx.text, anchor.quote, anchor.prefix, anchor.suffix, hint);
    if (hit) range = rangeFromIndex(idx, hit.start, hit.end);
  }
  const byId = findHeadingById(doc, anchor.heading_id);
  const byText = byId ? null : findHeadingByText(doc, anchor.heading_text);
  const decided = decideResolution({
    kind,
    anchor,
    docExists: true,
    docChanged,
    quoteSearchable: true,
    quoteFound: Boolean(range),
    headingIdFound: Boolean(byId),
    headingTextFound: Boolean(byText),
    isPdf: false,
  });
  return {
    ...decided,
    range: decided.method === 'quote' ? range : null,
    element: decided.method === 'heading_id' ? byId : decided.method === 'heading_text' ? byText : null,
    fraction: anchor.fraction,
  };
}

/** Scroll the document so the resolved place is in view. */
/** `top` puts a found passage at the very top (resume reading); the default leaves context above it. */
export function scrollToResolution(doc: Document, res: HtmlResolution, place: 'third' | 'top' = 'third'): void {
  const s = scroller(doc);
  if (res.range) {
    s.scrollTop = Math.max(0, s.scrollTop + rectTop(res.range) - (place === 'top' ? 0 : s.clientHeight / 3));
    return;
  }
  if (res.element) {
    s.scrollTop = Math.max(0, s.scrollTop + rectTop(res.element) - 8);
    return;
  }
  s.scrollTop = res.fraction * s.scrollHeight;
}

// ---------------------------------------------------------------- reading position

export type ReadingPosition = {
  fraction: number;
  progress: number;
  page: number | null;
  page_fraction: number | null;
  /** Text that was at the top of the viewport, so resume can re-find it. */
  quote?: string;
  prefix?: string;
  suffix?: string;
  heading_id?: string;
  heading_text?: string;
  doc_mtime?: number | null;
  doc_size?: number | null;
};

export function scrollMetrics(scrollTop: number, clientHeight: number, scrollHeight: number): { fraction: number; progress: number } {
  if (scrollHeight <= 0) return { fraction: 0, progress: 0 };
  return {
    fraction: clamp01(scrollTop / scrollHeight),
    progress: scrollHeight <= clientHeight ? 1 : clamp01((scrollTop + clientHeight) / scrollHeight),
  };
}

export function htmlReadingPosition(doc: Document): ReadingPosition {
  const s = scroller(doc);
  return { ...scrollMetrics(s.scrollTop, s.clientHeight, s.scrollHeight), page: null, page_fraction: null };
}

export function restoreHtmlPosition(doc: Document, fraction: number): void {
  const s = scroller(doc);
  s.scrollTop = clamp01(fraction) * s.scrollHeight;
}

/** Scroll position plus the visible text at the top, saved the same way as a bookmark anchor. */
export function captureHtmlReading(doc: Document, docMtime: number | null, docSize: number | null = null): ReadingPosition {
  const pos = htmlReadingPosition(doc);
  const anchor = anchorFromViewport(doc, docMtime);
  return {
    ...pos,
    quote: anchor.quote,
    prefix: anchor.prefix,
    suffix: anchor.suffix,
    heading_id: anchor.heading_id,
    heading_text: anchor.heading_text,
    doc_mtime: anchor.doc_mtime,
    doc_size: docSize,
  };
}

export function readingAnchorFromPosition(pos: ReadingPosition): Anchor {
  return {
    ...emptyAnchor(),
    quote: pos.quote ?? '',
    prefix: pos.prefix ?? '',
    suffix: pos.suffix ?? '',
    heading_id: pos.heading_id ?? '',
    heading_text: pos.heading_text ?? '',
    fraction: pos.fraction,
    page: pos.page,
    page_fraction: pos.page_fraction,
    doc_mtime: pos.doc_mtime ?? null,
    doc_size: pos.doc_size ?? null,
  };
}

/** Quote, then heading, then fraction — the same order as a bookmark. */
export function resolveReadingPosition(doc: Document, pos: ReadingPosition, docMtime: number | null): HtmlResolution {
  const anchor = readingAnchorFromPosition(pos);
  return resolveInDocument(doc, anchor.quote.trim() ? 'passage' : 'spot', anchor, docMtime);
}

export function restoreHtmlReading(doc: Document, pos: ReadingPosition, docMtime: number | null): HtmlResolution {
  const res = resolveReadingPosition(doc, pos, docMtime);
  scrollToResolution(doc, res, 'top');
  return res;
}

type PageBox = { page: number; top: number; height: number };

function pdfPages(pagesHost: HTMLElement): PageBox[] {
  return Array.from(pagesHost.querySelectorAll<HTMLElement>('.page[data-page-number]')).map((el) => ({
    page: Number(el.dataset.pageNumber),
    top: el.offsetTop,
    height: el.offsetHeight,
  }));
}

/** Page under the top of the PDF scroller and how far into it, from page boxes. */
export function pdfPageAt(pages: PageBox[], scrollTop: number): { page: number; page_fraction: number } | null {
  if (!pages.length) return null;
  let cur = pages[0];
  for (const p of pages) {
    if (p.top <= scrollTop + 1) cur = p;
    else break;
  }
  return { page: cur.page, page_fraction: clamp01((scrollTop - cur.top) / (cur.height || 1)) };
}

export function pdfReadingPosition(scrollEl: HTMLElement, pagesHost: HTMLElement): ReadingPosition {
  const m = scrollMetrics(scrollEl.scrollTop, scrollEl.clientHeight, scrollEl.scrollHeight);
  const at = pdfPageAt(pdfPages(pagesHost), scrollEl.scrollTop);
  return { ...m, page: at?.page ?? null, page_fraction: at?.page_fraction ?? null };
}

/** Scroll a PDF to a page (+ fraction). Falls back to the overall fraction. Returns false if the page is not there. */
export function restorePdfPosition(
  scrollEl: HTMLElement,
  pagesHost: HTMLElement,
  pos: { page: number | null; page_fraction: number | null; fraction: number },
): boolean {
  if (pos.page) {
    const box = pdfPages(pagesHost).find((p) => p.page === pos.page);
    if (box) {
      scrollEl.scrollTop = box.top + (pos.page_fraction ?? 0) * box.height;
      return true;
    }
  }
  scrollEl.scrollTop = clamp01(pos.fraction) * scrollEl.scrollHeight;
  return false;
}

export function pdfAnchor(scrollEl: HTMLElement, pagesHost: HTMLElement, quote: string, docMtime: number | null): Anchor {
  const pos = pdfReadingPosition(scrollEl, pagesHost);
  return {
    ...emptyAnchor(),
    quote: normalizeSpace(quote).trim().slice(0, QUOTE_MAX),
    fraction: pos.fraction,
    page: pos.page,
    page_fraction: pos.page_fraction,
    doc_mtime: docMtime,
  };
}

export function resolveInPdf(
  pagesHost: HTMLElement,
  anchor: Anchor,
  docMtime: number | null,
): { method: FindMethod; status: BookmarkStatus } {
  const pages = pdfPages(pagesHost);
  const pageThere = !anchor.page || pages.some((p) => p.page === anchor.page);
  const decided = decideResolution({
    kind: anchor.quote ? 'passage' : 'spot',
    anchor,
    docExists: true,
    docChanged: documentChanged(anchor, docMtime) || !pageThere,
    quoteSearchable: false,
    quoteFound: false,
    headingIdFound: false,
    headingTextFound: false,
    isPdf: true,
  });
  return decided;
}

// ---------------------------------------------------------------- highlights

type HighlightCtor = new (...ranges: Range[]) => unknown;
type HighlightWindow = Window & {
  Highlight?: HighlightCtor;
  CSS?: { highlights?: Map<string, unknown> };
};

export function supportsCssHighlights(doc: Document): boolean {
  const view = doc.defaultView as HighlightWindow | null;
  return Boolean(view?.Highlight && view.CSS?.highlights);
}

function ensureHighlightStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent =
    `::highlight(${HIGHLIGHT_NAME}){background-color:rgba(255,213,79,.55);color:inherit}` +
    `mark[${MARK_ATTR}]{background-color:rgba(255,213,79,.55);color:inherit;padding:0}`;
  (doc.head ?? doc.documentElement).appendChild(style);
}

function unwrapMarks(doc: Document): void {
  for (const mark of Array.from(doc.querySelectorAll(`mark[${MARK_ATTR}]`))) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

function wrapRange(doc: Document, range: Range): void {
  const root = range.commonAncestorContainer;
  const texts: Text[] = [];
  if (root.nodeType === 3) texts.push(root as Text);
  else {
    const walker = doc.createTreeWalker(root, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (range.intersectsNode(n)) texts.push(n as Text);
    }
  }
  const pieces: { node: Text; start: number; end: number }[] = texts.map((t) => ({
    node: t,
    start: t === range.startContainer ? range.startOffset : 0,
    end: t === range.endContainer ? range.endOffset : t.data.length,
  }));
  for (const { node, start, end } of pieces) {
    if (end <= start || skipped(node)) continue;
    if (end < node.data.length) node.splitText(end);
    const piece = start > 0 ? node.splitText(start) : node;
    const mark = doc.createElement('mark');
    mark.setAttribute(MARK_ATTR, '');
    piece.parentNode?.insertBefore(mark, piece);
    mark.appendChild(piece);
  }
}

/**
 * Paint permanent bookmark highlights. Uses the CSS Custom Highlight API when the
 * engine has it (WebView2/Chromium): ranges are part of layout, so they follow
 * document zoom and need no DOM changes. Older engines get <mark> wrappers.
 */
export function paintHighlights(doc: Document, ranges: Range[]): 'css' | 'marks' | 'none' {
  clearHighlights(doc);
  if (!ranges.length) return 'none';
  ensureHighlightStyle(doc);
  const view = doc.defaultView as HighlightWindow | null;
  if (view?.Highlight && view.CSS?.highlights) {
    view.CSS.highlights.set(HIGHLIGHT_NAME, new view.Highlight(...ranges));
    return 'css';
  }
  // Wrap from last to first so earlier ranges keep valid offsets.
  for (const r of [...ranges].reverse()) wrapRange(doc, r);
  return 'marks';
}

export function clearHighlights(doc: Document): void {
  const view = doc.defaultView as HighlightWindow | null;
  view?.CSS?.highlights?.delete(HIGHLIGHT_NAME);
  unwrapMarks(doc);
}

export type HighlightTarget = { id: string; kind: BookmarkKind; status: BookmarkStatus; anchor: Anchor };

export type HighlightResult = { id: string; resolution: HtmlResolution; highlighted: boolean };

/** Resolve every bookmark of the open document and paint the exact passages. */
export function refreshHighlights(doc: Document, targets: HighlightTarget[], docMtime: number | null): HighlightResult[] {
  clearHighlights(doc);
  const index = buildTextIndex(doc.body ?? doc.documentElement);
  const results: HighlightResult[] = [];
  const ranges: Range[] = [];
  for (const t of targets) {
    const resolution = resolveInDocument(doc, t.kind, t.anchor, docMtime, index);
    const highlighted = shouldHighlight(t.kind, t.status, resolution) && Boolean(resolution.range);
    if (highlighted && resolution.range) ranges.push(resolution.range);
    results.push({ id: t.id, resolution, highlighted });
  }
  paintHighlights(doc, ranges);
  return results;
}

/**
 * Keep highlights alive while the page re-renders its own content (scripts that
 * replace nodes). Repaint at most about once a second: the first change paints
 * immediately, and changes during that second paint once more when it ends.
 * Ignores our own <mark> edits.
 */
export function watchHighlights(doc: Document, repaint: () => void, intervalMs = 1000): () => void {
  const View = doc.defaultView as (Window & { MutationObserver?: typeof MutationObserver }) | null;
  const MO = View?.MutationObserver ?? (typeof MutationObserver !== 'undefined' ? MutationObserver : undefined);
  const target = doc.body ?? doc.documentElement;
  if (!MO || !target) return () => undefined;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  let lastRun = Number.NEGATIVE_INFINITY;
  let stopped = false;
  const ours = (n: Node) => n.nodeType === 1 && (n as Element).hasAttribute?.(MARK_ATTR);
  const run = () => {
    if (stopped) return;
    trailing = undefined;
    lastRun = Date.now();
    observer.disconnect();
    try {
      repaint();
    } finally {
      if (!stopped) observer.observe(target, { childList: true, subtree: true, characterData: true });
    }
  };
  const observer = new MO((records) => {
    const relevant = records.some((r) => {
      if (ours(r.target)) return false;
      if (r.type === 'characterData') return true;
      const nodes = [...Array.from(r.addedNodes), ...Array.from(r.removedNodes)];
      return nodes.some((n) => !ours(n));
    });
    if (!relevant) return;
    const elapsed = Date.now() - lastRun;
    if (elapsed >= intervalMs) {
      if (trailing) clearTimeout(trailing);
      run();
      return;
    }
    if (!trailing) trailing = setTimeout(run, intervalMs - elapsed);
  });
  observer.observe(target, { childList: true, subtree: true, characterData: true });
  return () => {
    stopped = true;
    if (trailing) clearTimeout(trailing);
    observer.disconnect();
  };
}

// ---------------------------------------------------------------- keyboard

/** Ctrl+D / Cmd+D. Always preventDefault so the browser/WebView2 bookmark dialog never shows. */
export function handleBookmarkShortcut(event: KeyboardEvent, open: () => void): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  if ((event.key || '').toLowerCase() !== 'd') return false;
  event.preventDefault();
  event.stopPropagation();
  open();
  return true;
}
