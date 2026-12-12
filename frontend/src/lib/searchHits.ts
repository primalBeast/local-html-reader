/**
 * Search-hit list: grouping, paging, cancellation, keyboard movement,
 * and the "does this mark match the snippet?" check.
 *
 * The quote fallback calls findQuote / resolveInDocument. It does not search on its own.
 */
import {
  buildTextIndex,
  emptyAnchor,
  findQuote,
  normalizeSpace,
  resolveInDocument,
  textPosAt,
  type Anchor,
  type HtmlResolution,
} from './anchor';
import type { HitParagraph, HitSnippet, HitsPage, SearchContextLength, TreeNode } from './api';

export type { HitSnippet, HitsPage, SearchContextLength };
export type ContextLength = SearchContextLength;

export const FILES_PER_PAGE = 50;
export const HIT_PAGE_LIMIT = 200;
/**
 * Hits fetched for the first page of a file, in the tree and in All hits.
 * Show more loads further pages of this size.
 */
export const PANEL_HIT_CAP = 200;
export const ROW_HEIGHT = 28;
export const VIRTUAL_OVERSCAN = 8;
export const PEEK_DEFAULT = 160;
export const PEEK_MIN = 72;
export const PEEK_MAX = 420;
/** How many hit lists Expand all fetches at once. */
export const EXPAND_ALL_CONCURRENCY = 5;

const CONTEXT_AGREE = 12;
const HIT_FOCUS = '.hit-list, .hit-row, .hits-more, .peek-body';
const HIT_IGNORE = '.peek-collapse, .peek-resize, .hits-toggle, .context-select, .all-hits-toggle';

export type FileRef = {
  root_id: string;
  rel: string;
  name: string;
  root_path: string;
  size?: number;
  mtime?: number;
  match_count?: number;
  capped?: boolean;
};

export type FileHitState =
  | { status: 'loading' }
  | {
      status: 'ready';
      total: number;
      hits: HitSnippet[];
      capped?: boolean;
      /** True while Show more is fetching the next page. Hits already shown stay put. */
      loadingMore?: boolean;
      /** The server returned no further hits. A capped file then shows a short note. */
      exhausted?: boolean;
    }
  | { status: 'error' };

export type HitViewStatus = 'idle' | 'loading' | 'partial' | 'ready' | 'error';

export type FlatRow =
  | { kind: 'head'; key: string; file: FileRef }
  | { kind: 'hit'; key: string; file: FileRef; hit: HitSnippet }
  | { kind: 'more'; key: string; file: FileRef; label: string; action: 'more' | 'note'; loading: boolean }
  | { kind: 'loading'; key: string; file: FileRef }
  | { kind: 'error'; key: string; file: FileRef };

export type HitQuery = {
  q: string;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  context: ContextLength;
};

export type HitCursor = { fileKey: string; index: number };

export type NavThen = 'first' | 'last' | 'after';

export type NavStep =
  | { type: 'move'; cursor: HitCursor }
  | { type: 'load'; fileKey: string; file: FileRef; then: NavThen; afterIndex?: number }
  | { type: 'note'; fileKey: string; file: FileRef }
  | { type: 'stay'; cursor: HitCursor | null };

export type MarkContext = { before: string; match: string; after: string };

export type LocatePlan =
  | { method: 'mark'; index: number }
  | { method: 'quote'; start: number; end: number }
  | { method: 'page'; page: number }
  | { method: 'none' };

export type SearchPanelSettings = {
  search_context: ContextLength;
  search_all_hits: boolean;
};

export function fileKey(file: { root_id: string; rel: string }): string {
  return `${file.root_id}:${file.rel}`;
}

export function fileFromNode(node: TreeNode): FileRef {
  return {
    root_id: node.root_id,
    rel: node.rel,
    name: node.name,
    root_path: node.root_path,
    size: node.size,
    mtime: node.mtime,
    match_count: node.match_count,
    capped: node.capped === true,
  };
}

/** Files in the same order the tree draws them. */
export function filesInTree(nodes: TreeNode[]): FileRef[] {
  const out: FileRef[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'file') out.push(fileFromNode(node));
      else if (node.children?.length) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/** Matching files Expand all opens, in tree order. A count of zero is not a match. */
export function filesToExpand(nodes: TreeNode[]): FileRef[] {
  return filesInTree(nodes).filter((file) => (file.match_count ?? 0) > 0);
}

/** Open every file in `files`. Keys already open stay open. */
export function expandAllState(
  current: Readonly<Record<string, boolean>>,
  files: readonly { root_id: string; rel: string }[],
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...current };
  for (const file of files) next[fileKey(file)] = true;
  return next;
}

/** Close every expanded hit list. */
export function collapseAllState(): Record<string, boolean> {
  return {};
}

export type TaskPoolResult = {
  started: number;
  finished: number;
  cancelled: boolean;
};

/**
 * Run `task` over `items` with at most `concurrency` calls in flight.
 * An aborted `signal` starts nothing further. A task already running should
 * watch that same signal and settle, so cancellation can finish.
 * The default concurrency is {@link EXPAND_ALL_CONCURRENCY}.
 */
export async function runTaskPool<T>(
  items: readonly T[],
  task: (item: T, index: number, signal: AbortSignal) => Promise<unknown>,
  options?: { concurrency?: number; signal?: AbortSignal },
): Promise<TaskPoolResult> {
  const requested = options?.concurrency ?? EXPAND_ALL_CONCURRENCY;
  const concurrency = Math.max(1, Math.trunc(Number.isFinite(requested) ? requested : EXPAND_ALL_CONCURRENCY));
  const signal = options?.signal;
  if (signal?.aborted || items.length === 0) {
    return { started: 0, finished: 0, cancelled: signal?.aborted === true };
  }

  let cursor = 0;
  let started = 0;
  let finished = 0;
  let cancelled = false;
  let failure: unknown;

  const lane = async (): Promise<void> => {
    while (cursor < items.length) {
      if (signal?.aborted) {
        cancelled = true;
        return;
      }
      const index = cursor;
      cursor += 1;
      started += 1;
      try {
        await task(items[index] as T, index, signal ?? neverAborted());
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) cancelled = true;
        else if (failure === undefined) failure = err;
      } finally {
        finished += 1;
      }
    }
  };

  const lanes = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: lanes }, () => lane()));
  if (signal?.aborted) cancelled = true;
  if (failure !== undefined && !cancelled) throw failure;
  return { started, finished, cancelled };
}

let idleAbort: AbortSignal | undefined;

function neverAborted(): AbortSignal {
  if (!idleAbort) idleAbort = new AbortController().signal;
  return idleAbort;
}

export type LinkedAbort = {
  signal: AbortSignal;
  /** Drop parent listeners. Also runs when the linked signal aborts. */
  unlink: () => void;
};

/** Abort `signal` when any parent aborts. Already-aborted parents abort it now. */
export function linkAbortSignals(signals: readonly AbortSignal[]): LinkedAbort {
  const controller = new AbortController();
  const onParent = () => controller.abort();
  const unlink = () => {
    for (const parent of signals) parent.removeEventListener('abort', onParent);
  };
  if (signals.some((parent) => parent.aborted)) {
    controller.abort();
    return { signal: controller.signal, unlink };
  }
  for (const parent of signals) parent.addEventListener('abort', onParent);
  controller.signal.addEventListener('abort', unlink, { once: true });
  return { signal: controller.signal, unlink };
}

export function queryKey(q: HitQuery): string {
  return `${q.q}\n${q.regex ? 1 : 0}${q.matchCase ? 1 : 0}${q.wholeWord ? 1 : 0}\n${q.context}`;
}

/** Query text and match flags. Context length is not part of a new search. */
export function searchKey(q: HitQuery): string {
  return `${q.q}\n${q.regex ? 1 : 0}${q.matchCase ? 1 : 0}${q.wholeWord ? 1 : 0}`;
}

export type QueryTransition = 'same' | 'context' | 'search';

/**
 * `search` when the text or match flags change, and when there is no previous query.
 * `context` when only the context length changes.
 * `same` when nothing that affects hits changed.
 */
export function queryTransition(prev: HitQuery | null, next: HitQuery): QueryTransition {
  if (!prev || searchKey(prev) !== searchKey(next)) return 'search';
  if (queryKey(prev) !== queryKey(next)) return 'context';
  return 'same';
}

/**
 * Expanded files after a query change.
 * A new search (text or flags) closes every file.
 * A context-only change keeps the files that are already open.
 */
export function expandedAfterQuery(
  current: Readonly<Record<string, boolean>>,
  prev: HitQuery | null,
  next: HitQuery,
): Record<string, boolean> {
  if (queryTransition(prev, next) === 'search') return collapseAllState();
  const kept: Record<string, boolean> = {};
  for (const [key, open] of Object.entries(current)) kept[key] = open;
  return kept;
}

const FORM_FEED = /\f/g;
const LINE_SEP = /\u2028|\u2029/g;

/**
 * PDF page breaks are U+000C. A <br> inside a paragraph is U+2028.
 * One-line rows drop both so they never show as a stray symbol.
 * The peek turns them into line breaks.
 */
export function displayHitText(text: string, multiline = false): string {
  const raw = text || '';
  if (multiline) return raw.replace(FORM_FEED, '\n').replace(LINE_SEP, '\n');
  return raw.replace(FORM_FEED, ' ').replace(LINE_SEP, ' ').replace(/\s+/g, ' ');
}

export function oneLine(text: string): string {
  return displayHitText(text, false);
}

/** Characters of the line kept before the match. Short is the narrow-row default. */
export const ROW_BEFORE_CHARS = 24;

const ROW_BEFORE_BY_CONTEXT: Record<ContextLength, number> = {
  short: 24,
  medium: 50,
  long: 90,
};

/** How many characters to keep before the match for the Context: setting. */
export function rowBeforeChars(context: ContextLength): number {
  return ROW_BEFORE_BY_CONTEXT[normalizeContext(context)];
}

/**
 * Keep the tail of the text before the match so the term stays in view.
 * A trimmed tail is cut on a word boundary and marked with an ellipsis.
 */
export function rowBefore(before: string, max = ROW_BEFORE_CHARS): string {
  const text = oneLine(before);
  const limit = Number.isFinite(max) ? Math.max(1, Math.trunc(max)) : ROW_BEFORE_CHARS;
  if (text.length <= limit) return text;
  let cut = text.length - limit;
  const space = text.indexOf(' ', cut);
  if (space >= 0 && space - cut < 10) cut = space + 1;
  if (cut <= 0 || cut >= text.length) return text;
  return `…${text.slice(cut)}`;
}

/** Full one-line hit, for the row tooltip. Not the trimmed row text. */
export function hitRowTitle(hit: { before: string; match: string; after: string }): string {
  return displayHitText(`${hit.before}${hit.match}${hit.after}`);
}

/** Hit total for the results list. A capped search shows "N+". */
export function formatHitCount(total: number, capped = false): string {
  const n = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  return capped ? `${n}+` : `${n}`;
}

/**
 * Badge for the open file. The count comes from the viewer.
 * `capped` is the server flag (the tree node, or /api/hits), never a client hit cap.
 */
export function openFileMatchCount(
  count: number,
  serverCapped: boolean | undefined,
): { match_count: number; capped: boolean } {
  const match_count = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  return { match_count, capped: serverCapped === true };
}

/** The first page of hits. Later pages stay in the list; this slice is not applied when drawing them. */
export function panelHits(hits: readonly HitSnippet[], cap = PANEL_HIT_CAP): HitSnippet[] {
  const limit = Number.isFinite(cap) ? Math.max(0, Math.trunc(cap)) : PANEL_HIT_CAP;
  return hits.length > limit ? hits.slice(0, limit) : hits.slice();
}

/** How many matches are past the panel cap. Zero when the file fits. */
export function remainingHitCount(total: number, cap = PANEL_HIT_CAP): number {
  const n = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  const limit = Number.isFinite(cap) ? Math.max(0, Math.trunc(cap)) : PANEL_HIT_CAP;
  return Math.max(0, n - limit);
}

/** Shown when a capped file has nothing further to page in. */
export const CAPPED_HITS_NOTE = 'No more hits in this list';

export type ShowMore =
  | { action: 'more'; label: string; offset: number; limit: number }
  | { action: 'note'; label: string };

type HitCount = {
  hits: { readonly length: number };
  total: number;
  capped?: boolean;
  exhausted?: boolean;
};

/**
 * The row under the hits loaded so far.
 * `Show 200 more (N remaining)` for a full next page,
 * `Show N more` when fewer than a page remain,
 * `Show 200 more (N+ remaining)` when the server count is capped.
 * A capped file whose server page came back empty (or whose counted hits are all loaded)
 * is a short note instead of a button. Null when the file fits in what is already loaded.
 */
export function showMoreFor(state: HitCount, page = PANEL_HIT_CAP): ShowMore | null {
  const pageSize = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : PANEL_HIT_CAP;
  const loaded = Math.max(0, Math.trunc(state.hits.length));
  const total = Number.isFinite(state.total) ? Math.max(0, Math.trunc(state.total)) : loaded;
  const capped = state.capped === true;
  const remaining = Math.max(0, total - loaded);
  if (state.exhausted || remaining <= 0) {
    if (capped && loaded > 0) return { action: 'note', label: CAPPED_HITS_NOTE };
    return null;
  }
  const take = Math.min(pageSize, remaining);
  let label: string;
  if (remaining < pageSize) label = `Show ${remaining} more`;
  else if (capped) label = `Show ${pageSize} more (${formatHitCount(remaining, true)} remaining)`;
  else label = `Show ${pageSize} more (${remaining} remaining)`;
  return { action: 'more', label, offset: loaded, limit: take };
}

/** True when Show more can still fetch a page for this file. */
export function fileHasMore(state: HitCount | null | undefined): boolean {
  if (!state) return false;
  return showMoreFor(state)?.action === 'more';
}

/** Append one hits page. An empty page marks the file exhausted and does not drop hits already shown. */
export function mergeHitPage(
  current: { hits: readonly HitSnippet[]; total: number; capped?: boolean },
  page: { hits: readonly HitSnippet[]; total: number; capped?: boolean },
): { hits: HitSnippet[]; total: number; capped: boolean; exhausted: boolean } {
  const capped = page.capped === true || current.capped === true;
  const total = Number.isFinite(page.total) ? Math.max(0, Math.trunc(page.total)) : current.hits.length;
  if (!page.hits.length) {
    return { hits: current.hits.slice(), total, capped, exhausted: true };
  }
  const seen = new Set(current.hits.map((hit) => hit.index));
  const hits = current.hits.slice();
  for (const hit of page.hits) {
    if (seen.has(hit.index)) continue;
    hits.push(hit);
    seen.add(hit.index);
  }
  return { hits, total, capped, exhausted: hits.length >= total };
}

/**
 * Fetch the next Show more page and append it.
 * Does nothing when the file has no further page.
 */
export async function appendHitPage(
  current: { hits: HitSnippet[]; total: number; capped?: boolean; exhausted?: boolean },
  loadPage: (offset: number, limit: number) => Promise<HitsPage>,
): Promise<{ hits: HitSnippet[]; total: number; capped: boolean; exhausted: boolean }> {
  const more = showMoreFor(current);
  if (!more || more.action !== 'more') {
    const total = Number.isFinite(current.total) ? Math.max(0, Math.trunc(current.total)) : current.hits.length;
    return {
      hits: current.hits.slice(),
      total,
      capped: current.capped === true,
      exhausted: current.exhausted === true || current.hits.length >= total,
    };
  }
  const page = await loadPage(more.offset, more.limit);
  return mergeHitPage(current, page);
}

/**
 * Label under the first page. Assumes `cap` hits are loaded when the file is longer than that.
 * Null when the file fits in the first page.
 */
export function remainingHitsLabel(total: number, serverCapped = false, cap = PANEL_HIT_CAP): string | null {
  const limit = Number.isFinite(cap) ? Math.max(0, Math.trunc(cap)) : PANEL_HIT_CAP;
  const n = Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0;
  const loaded = Math.min(limit, n);
  const more = showMoreFor({ hits: { length: loaded }, total: n, capped: serverCapped }, limit);
  if (!more || more.action !== 'more') return null;
  return more.label;
}

/** True once the panel has every hit, or the 200 it is willing to show. */
export function hitsFillPanel(
  state: { hits: readonly unknown[]; total: number },
  cap = PANEL_HIT_CAP,
): boolean {
  const limit = Number.isFinite(cap) ? Math.max(0, Math.trunc(cap)) : PANEL_HIT_CAP;
  const total = Number.isFinite(state.total) ? state.total : state.hits.length;
  return state.hits.length >= total || state.hits.length >= limit;
}

export function hitViewStatus(state: FileHitState | null | undefined): HitViewStatus {
  if (!state) return 'idle';
  if (state.status === 'loading') return 'loading';
  if (state.status === 'error') return 'error';
  if (!hitsFillPanel(state)) return 'partial';
  return 'ready';
}

/** All-hits rows: a file heading, then every hit loaded so far, a Show more row, a loading row, or an error. */
export function groupAllHits(files: FileRef[], states: ReadonlyMap<string, FileHitState>): FlatRow[] {
  const rows: FlatRow[] = [];
  for (const file of files) {
    const key = fileKey(file);
    rows.push({ kind: 'head', key: `head:${key}`, file });
    const state = states.get(key);
    const status = hitViewStatus(state);
    if (status === 'idle' || status === 'loading') {
      rows.push({ kind: 'loading', key: `loading:${key}`, file });
      continue;
    }
    if (status === 'error' || !state || state.status !== 'ready') {
      rows.push({ kind: 'error', key: `error:${key}`, file });
      continue;
    }
    for (const hit of state.hits) {
      rows.push({ kind: 'hit', key: `hit:${key}:${hit.index}`, file, hit });
    }
    if (status === 'partial') {
      rows.push({ kind: 'loading', key: `loading:${key}:more`, file });
      continue;
    }
    const more = showMoreFor(state);
    if (more) {
      rows.push({
        kind: 'more',
        key: `more:${key}`,
        file,
        label: more.label,
        action: more.action,
        loading: more.action === 'more' && state.loadingMore === true,
      });
    }
  }
  return rows;
}

/** How many files to have loaded after the next page. `loaded` is exclusive. */
export function nextFileCount(loaded: number, total: number, page = FILES_PER_PAGE): number {
  if (loaded >= total) return loaded;
  return Math.min(total, Math.max(0, loaded) + page);
}

export function virtualSlice(
  rowCount: number,
  scrollTop: number,
  viewport: number,
  rowHeight = ROW_HEIGHT,
  overscan = VIRTUAL_OVERSCAN,
): { start: number; end: number; offset: number; height: number } {
  const count = Math.max(0, rowCount);
  const height = count * rowHeight;
  if (count === 0) return { start: 0, end: 0, offset: 0, height: 0 };
  const start = Math.max(0, Math.floor(Math.max(0, scrollTop) / rowHeight) - overscan);
  const visible = Math.ceil(Math.max(rowHeight, viewport) / rowHeight) + overscan * 2;
  const end = Math.min(count, start + visible);
  return { start, end, offset: start * rowHeight, height };
}

export function rowIndexForHit(rows: FlatRow[], key: string, index: number): number {
  return rows.findIndex((row) => row.kind === 'hit' && fileKey(row.file) === key && row.hit.index === index);
}

export function hitAfter(hits: HitSnippet[], afterIndex: number, then: NavThen): HitSnippet | null {
  if (!hits.length) return null;
  if (then === 'first') return hits[0];
  if (then === 'last') return hits[hits.length - 1];
  const at = hits.findIndex((hit) => hit.index === afterIndex);
  if (at < 0) return hits[0];
  return hits[at + 1] ?? null;
}

/**
 * Move one hit up or down. `hitsFor` returns null when that file's hits are not loaded,
 * or every hit loaded so far (including pages Show more appended). `isComplete` is false
 * while the first page is still in flight; stepping off that incomplete file waits on it.
 *
 * When `hasMore` is true, Down from the last loaded hit lands on the Show more row and
 * Up from the next file returns to that row. Down from the row moves to the next file.
 * Up from the row returns to the last loaded hit. `fromNote` is that row having focus.
 * A file with no Show more row is crossed from its last hit straight into the neighbour.
 */
export function stepHit(
  files: FileRef[],
  cursor: HitCursor | null,
  delta: 1 | -1,
  hitsFor: (file: FileRef) => HitSnippet[] | null,
  isComplete: (file: FileRef) => boolean = () => true,
  fromNote = false,
  hasMore: (file: FileRef) => boolean = () => false,
): NavStep {
  let current = cursor;
  if (fromNote && current) {
    const noteKey = current.fileKey;
    const file = files.find((item) => fileKey(item) === noteKey);
    const hits = file ? hitsFor(file) : null;
    if (hits && hits.length) {
      const last = hits[hits.length - 1];
      if (delta < 0) return { type: 'move', cursor: { fileKey: noteKey, index: last.index } };
      current = { fileKey: noteKey, index: last.index };
    }
  }

  if (!files.length) return { type: 'stay', cursor: current };

  const walk = (start: number, then: 'first' | 'last'): NavStep => {
    for (let i = start; i >= 0 && i < files.length; i += delta) {
      const hits = hitsFor(files[i]);
      if (!hits || (!hits.length && !isComplete(files[i]))) {
        return { type: 'load', fileKey: fileKey(files[i]), file: files[i], then };
      }
      if (!hits.length) continue;
      if (then === 'last' && hasMore(files[i])) {
        return { type: 'note', fileKey: fileKey(files[i]), file: files[i] };
      }
      const hit = then === 'first' ? hits[0] : hits[hits.length - 1];
      return { type: 'move', cursor: { fileKey: fileKey(files[i]), index: hit.index } };
    }
    return { type: 'stay', cursor: current };
  };

  if (!current) return walk(delta > 0 ? 0 : files.length - 1, delta > 0 ? 'first' : 'last');

  const fileIdx = files.findIndex((file) => fileKey(file) === current.fileKey);
  if (fileIdx < 0) return walk(delta > 0 ? 0 : files.length - 1, delta > 0 ? 'first' : 'last');

  const hits = hitsFor(files[fileIdx]);
  if (!hits) {
    return {
      type: 'load',
      fileKey: current.fileKey,
      file: files[fileIdx],
      then: delta > 0 ? 'first' : 'last',
    };
  }
  const at = hits.findIndex((hit) => hit.index === current.index);
  if (at >= 0) {
    const nextAt = at + delta;
    if (nextAt >= 0 && nextAt < hits.length) {
      return { type: 'move', cursor: { fileKey: current.fileKey, index: hits[nextAt].index } };
    }
    if (delta > 0 && nextAt >= hits.length && !isComplete(files[fileIdx])) {
      return {
        type: 'load',
        fileKey: current.fileKey,
        file: files[fileIdx],
        then: 'after',
        afterIndex: current.index,
      };
    }
    if (delta > 0 && nextAt >= hits.length && !fromNote && hasMore(files[fileIdx])) {
      return { type: 'note', fileKey: current.fileKey, file: files[fileIdx] };
    }
  } else if (!isComplete(files[fileIdx])) {
    return {
      type: 'load',
      fileKey: current.fileKey,
      file: files[fileIdx],
      then: delta > 0 ? 'first' : 'last',
    };
  }
  return walk(fileIdx + delta, delta > 0 ? 'first' : 'last');
}

export type HitActivate = 'open-hit' | 'open-file' | 'show-more' | 'move-prev' | 'move-next' | 'escape' | 'ignore';

/**
 * Enter on Show more loads the next page. Enter on the open-file link opens the file.
 * Enter on a hit opens that hit.
 */
export function hitActivation(action: HitKeyAction, onNote: boolean, onOpenLink = false): HitActivate {
  switch (action) {
    case 'prev':
      return 'move-prev';
    case 'next':
      return 'move-next';
    case 'open':
      if (onOpenLink) return 'open-file';
      return onNote ? 'show-more' : 'open-hit';
    case 'escape':
      return 'escape';
    default:
      return 'ignore';
  }
}

export type HitKeyAction = 'prev' | 'next' | 'open' | 'escape' | 'ignore';

export function hitKeyAction(key: string): HitKeyAction {
  switch (key) {
    case 'ArrowUp':
      return 'prev';
    case 'ArrowDown':
      return 'next';
    case 'Enter':
      return 'open';
    case 'Escape':
      return 'escape';
    default:
      return 'ignore';
  }
}

/** True when the event target is the hit list or the peek body, not a control inside them. */
export function isHitFocusTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as Element;
  if (el.closest(HIT_IGNORE)) return false;
  return Boolean(el.closest(HIT_FOCUS));
}

/** Abort in-flight hit requests when the query, flags, or context length change. */
export class HitSession {
  private controller = new AbortController();
  private gen = 0;
  key = '';

  /** Drop every in-flight request, including when the panel goes away. */
  cancel(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.gen += 1;
    this.key = '';
  }

  begin(next: HitQuery): { generation: number; signal: AbortSignal; changed: boolean } {
    const key = queryKey(next);
    if (key === this.key) {
      return { generation: this.gen, signal: this.controller.signal, changed: false };
    }
    this.controller.abort();
    this.controller = new AbortController();
    this.gen += 1;
    this.key = key;
    return { generation: this.gen, signal: this.controller.signal, changed: true };
  }

  current(generation: number): boolean {
    return generation === this.gen && !this.controller.signal.aborted;
  }

  get generation(): number {
    return this.gen;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/** Resolve `pending` only when this generation is still the current query. */
export async function acceptHits<T>(
  session: HitSession,
  generation: number,
  pending: Promise<T>,
): Promise<T | null> {
  try {
    const value = await pending;
    if (!session.current(generation)) return null;
    return value;
  } catch (err) {
    if (isAbortError(err) || !session.current(generation)) return null;
    throw err;
  }
}

/**
 * Page through /api/hits until the first page ({@link PANEL_HIT_CAP} hits) or `total` is in hand.
 * Does not request a page past that cap. Later pages are loaded by {@link appendHitPage}.
 * `onPage` sees each accumulated page.
 */
export async function collectHits(
  loadPage: (offset: number, limit: number) => Promise<HitsPage>,
  onPage: (hits: HitSnippet[], total: number, capped: boolean) => void,
  signal?: AbortSignal,
): Promise<void> {
  const all: HitSnippet[] = [];
  let total = Number.POSITIVE_INFINITY;
  let capped = false;
  let offset = 0;
  while (offset < total && all.length < PANEL_HIT_CAP) {
    if (signal?.aborted) return;
    const limit = Math.min(HIT_PAGE_LIMIT, PANEL_HIT_CAP - all.length);
    const page = await loadPage(offset, limit);
    if (signal?.aborted) return;
    total = Number.isFinite(page.total) ? page.total : all.length + page.hits.length;
    capped = page.capped === true;
    if (!page.hits.length) {
      onPage(all.slice(), total, capped);
      return;
    }
    const room = PANEL_HIT_CAP - all.length;
    all.push(...page.hits.slice(0, room));
    onPage(all.slice(), total, capped);
    offset = all.length;
    if (all.length >= total || all.length >= PANEL_HIT_CAP) return;
  }
}

export function normalizeContext(value: unknown): ContextLength {
  if (typeof value === 'string') {
    const key = value.trim().toLowerCase();
    if (key === 'short' || key === 'medium' || key === 'long') return key;
  }
  return 'medium';
}

export function normalizeAllHits(value: unknown): boolean {
  return value === true;
}

export function readSearchPanel(
  raw: { search_context?: unknown; search_all_hits?: unknown } | null | undefined,
): SearchPanelSettings {
  return {
    search_context: normalizeContext(raw?.search_context),
    search_all_hits: normalizeAllHits(raw?.search_all_hits),
  };
}

/** Body for PATCH /api/settings. Epoch fields are not included. */
export function searchPanelPatch(panel: SearchPanelSettings): SearchPanelSettings {
  return {
    search_context: normalizeContext(panel.search_context),
    search_all_hits: panel.search_all_hits === true,
  };
}

/**
 * Save the search panel on the server. `storage` is accepted so a test can prove
 * these keys are never written to localStorage (pywebview private mode wipes it).
 */
export function persistSearchPanel(
  panel: SearchPanelSettings,
  save: (body: SearchPanelSettings) => void,
  storage?: { setItem: (key: string, value: string) => void },
): void {
  void storage;
  save(searchPanelPatch(panel));
}

export function clampPeekHeight(height: number, max = PEEK_MAX): number {
  if (!Number.isFinite(height)) return PEEK_DEFAULT;
  return Math.round(Math.min(max, Math.max(PEEK_MIN, height)));
}

export const PEEK_SAVE_DELAY = 300;

export type PeekSettings = {
  search_peek_height: number;
  search_peek_collapsed: boolean;
};

export function normalizePeekHeight(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return clampPeekHeight(value);
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return clampPeekHeight(n);
  }
  return PEEK_DEFAULT;
}

export function normalizePeekCollapsed(value: unknown): boolean {
  return value === true;
}

export function readPeekSettings(
  raw: { search_peek_height?: unknown; search_peek_collapsed?: unknown } | null | undefined,
): PeekSettings {
  return {
    search_peek_height: normalizePeekHeight(raw?.search_peek_height),
    search_peek_collapsed: normalizePeekCollapsed(raw?.search_peek_collapsed),
  };
}

/** Body for PATCH /api/settings. Epoch fields are not included. */
export function peekSettingsPatch(peek: PeekSettings): PeekSettings {
  return {
    search_peek_height: normalizePeekHeight(peek.search_peek_height),
    search_peek_collapsed: peek.search_peek_collapsed === true,
  };
}

/**
 * Save the peek on the server. `storage` is accepted so a test can prove
 * these keys are never written to localStorage.
 */
export function persistPeekSettings(
  peek: PeekSettings,
  save: (body: PeekSettings) => void,
  storage?: { setItem: (key: string, value: string) => void },
): void {
  void storage;
  save(peekSettingsPatch(peek));
}

/** Drag resets the timer. `flush` saves immediately (pointer-up or collapse). */
export function createPeekSaver(save: (body: PeekSettings) => void, delay = PEEK_SAVE_DELAY) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: PeekSettings | null = null;
  const write = () => {
    timer = undefined;
    if (!latest) return;
    const body = latest;
    latest = null;
    persistPeekSettings(body, save);
  };
  return {
    drag(peek: PeekSettings) {
      latest = peek;
      if (timer) clearTimeout(timer);
      timer = setTimeout(write, delay);
    },
    flush(peek: PeekSettings) {
      latest = peek;
      if (timer) clearTimeout(timer);
      write();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      latest = null;
    },
  };
}

export function splitParagraph(
  paragraph: string,
  start: number,
  end: number,
): { before: string; match: string; after: string } {
  const a = Math.max(0, Math.min(Number.isFinite(start) ? start : 0, paragraph.length));
  const b = Math.max(a, Math.min(Number.isFinite(end) ? end : a, paragraph.length));
  return { before: paragraph.slice(0, a), match: paragraph.slice(a, b), after: paragraph.slice(b) };
}

export function paragraphParts(body: HitParagraph | null): { before: string; match: string; after: string } | null {
  if (!body) return null;
  return splitParagraph(body.paragraph || '', body.match_start, body.match_end);
}

function sharedTail(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1;
  return n;
}

function sharedHead(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

function edgeAgrees(hitSide: string, markSide: string, edge: 'start' | 'end'): boolean {
  const hit = normalizeSpace(hitSide).trim();
  const mark = normalizeSpace(markSide).trim();
  if (!hit) return true;
  if (!mark) return false;
  const shared = edge === 'end' ? sharedTail(mark, hit) : sharedHead(mark, hit);
  return shared >= Math.min(CONTEXT_AGREE, hit.length, mark.length);
}

/** The mark's neighbours agree with the server snippet's before/after text. */
export function contextsAgree(
  hit: { before: string; after: string },
  mark: { before: string; after: string },
): boolean {
  return edgeAgrees(hit.before, mark.before, 'end') && edgeAgrees(hit.after, mark.after, 'start');
}

export function hitFallbackAnchor(hit: { before: string; match: string; after: string }): Anchor {
  return {
    ...emptyAnchor(),
    quote: normalizeSpace(hit.match).trim(),
    prefix: normalizeSpace(hit.before),
    suffix: normalizeSpace(hit.after),
  };
}

/**
 * Prefer mark `index` when its surrounding text matches the hit.
 * Otherwise locate the quote with findQuote (prefix = before, suffix = after).
 * PDFs use the page number and do not search the text.
 */
export function locateHit(args: {
  isPdf: boolean;
  page?: number | null;
  index: number;
  hit: { before: string; match: string; after: string };
  markAtIndex: MarkContext | null;
  documentText?: string;
}): LocatePlan {
  if (args.isPdf) {
    if (args.page && args.page > 0) return { method: 'page', page: args.page };
    return { method: 'none' };
  }
  const mark = args.markAtIndex;
  const sameMatch =
    !!mark && normalizeSpace(mark.match).trim() === normalizeSpace(args.hit.match).trim();
  if (mark && sameMatch && contextsAgree(args.hit, mark)) {
    return { method: 'mark', index: args.index };
  }
  const anchor = hitFallbackAnchor(args.hit);
  const found = findQuote(args.documentText ?? '', anchor.quote, anchor.prefix, anchor.suffix, null);
  if (found) return { method: 'quote', start: found.start, end: found.end };
  return { method: 'none' };
}

/** Quote lookup from the bookmark anchor module. Not a second search implementation. */
export function fallbackResolution(
  doc: Document,
  hit: { before: string; match: string; after: string },
): HtmlResolution {
  return resolveInDocument(doc, 'passage', hitFallbackAnchor(hit), null);
}

/** Before/after text of a find mark, taken from the same normalised text index findQuote uses. */
export function markContextFromElement(mark: HTMLElement, radius = 250): MarkContext {
  const doc = mark.ownerDocument;
  const fallback = normalizeSpace(mark.textContent || '').trim();
  if (!doc?.body && !doc?.documentElement) return { before: '', match: fallback, after: '' };
  const root = doc.body ?? doc.documentElement;
  const index = buildTextIndex(root);
  const range = doc.createRange();
  try {
    range.selectNodeContents(mark);
  } catch {
    return { before: '', match: fallback, after: '' };
  }
  const start = textPosAt(index, range.startContainer, range.startOffset);
  const end = Math.max(start, textPosAt(index, range.endContainer, range.endOffset));
  return {
    before: index.text.slice(Math.max(0, start - radius), start),
    match: index.text.slice(start, end) || fallback,
    after: index.text.slice(end, end + radius),
  };
}

export function markIndexForRange(marks: HTMLElement[], range: Range | null): number {
  if (!range) return -1;
  return marks.findIndex((mark) => {
    try {
      if (typeof range.intersectsNode === 'function' && range.intersectsNode(mark)) return true;
      return mark.contains(range.startContainer);
    } catch {
      return false;
    }
  });
}
