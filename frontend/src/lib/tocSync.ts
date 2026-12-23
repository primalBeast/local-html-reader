/**
 * When a file opens, or a left-pane search hit jumps, the TOC follows the
 * scroll position those actions land on. Sync waits until that scroll has
 * been applied, then moves only the TOC scroller.
 */

export type TocEntry = { id: string; position: number };

export type TocOpenPlan = {
  /** A saved reading position (or bookmark) will scroll the document. */
  restore: boolean;
  /** A search hit, or the open file's list query, will scroll the document. */
  search: boolean;
  restoreDone: boolean;
  searchDone: boolean;
};

/** `restore` / `search` start unfinished. A step that will not run starts done. */
export function tocOpenPlan(opts: { restore: boolean; search: boolean }): TocOpenPlan {
  return {
    restore: opts.restore,
    search: opts.search,
    restoreDone: !opts.restore,
    searchDone: !opts.search,
  };
}

export function tocOpenMark(plan: TocOpenPlan, step: 'restore' | 'search'): TocOpenPlan {
  if (step === 'restore') return { ...plan, restoreDone: true };
  return { ...plan, searchDone: true };
}

/** True only after every scroll this open asked for has finished. */
export function tocOpenReady(plan: TocOpenPlan | null): boolean {
  if (!plan) return false;
  return plan.restoreDone && plan.searchDone;
}

/**
 * Section that owns `position`: the last entry at or before it.
 * Above every entry, the first entry. Null when nothing has a position.
 * Entry order is document order; equal positions keep the later entry.
 */
export function activeTocId(entries: readonly TocEntry[], position: number): string | null {
  if (!Number.isFinite(position)) return null;
  const ordered = entries
    .map((entry, index) => ({ entry, index }))
    .filter((row) => row.entry.id !== '' && Number.isFinite(row.entry.position))
    .sort((a, b) => a.entry.position - b.entry.position || a.index - b.index);
  if (!ordered.length) return null;
  let active = ordered[0].entry.id;
  for (const row of ordered) {
    if (row.entry.position <= position) active = row.entry.id;
    else break;
  }
  return active;
}

export type TocBox = { top: number; bottom: number; height: number };

/**
 * Visual pixels to add to the TOC scroller so `item`'s vertical center lands
 * on `container`'s vertical center. Still returns a delta when the item is
 * already fully visible (including near the top or bottom edge).
 * Positive moves the content up (increase `scrollTop`).
 */
export function centerScrollDelta(container: TocBox, item: TocBox): number {
  const values = [container.top, container.height, item.top, item.height];
  if (!values.every((n) => Number.isFinite(n))) return 0;
  const paneCenter = container.top + container.height / 2;
  const itemCenter = item.top + item.height / 2;
  return itemCenter - paneCenter;
}

/** Visual delta to CSS `scrollTop` units. Scale 1 when a size is missing. */
function visualToCss(visualDelta: number, visualHeight: number, cssHeight: number): number {
  if (!Number.isFinite(visualDelta)) return visualDelta;
  if (!Number.isFinite(visualHeight) || visualHeight <= 0) return visualDelta;
  if (!Number.isFinite(cssHeight) || cssHeight <= 0) return visualDelta;
  return visualDelta / (visualHeight / cssHeight);
}

/**
 * Vertically center `item` inside `container`, changing only `container.scrollTop`.
 * Runs even when the item is already visible. Clamped to `[0, maxScroll]`.
 * The document and other scrollers stay put.
 */
export function scrollIntoContainer(container: HTMLElement, item: HTMLElement): void {
  const pane = container.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  const visualDelta = centerScrollDelta(
    { top: pane.top, bottom: pane.bottom, height: pane.height },
    { top: box.top, bottom: box.bottom, height: box.height },
  );
  if (!Number.isFinite(visualDelta) || Math.abs(visualDelta) < 1) return;
  const cssHeight = container.offsetHeight || container.clientHeight;
  const cssDelta = visualToCss(visualDelta, pane.height, cssHeight);
  const maxScroll = container.scrollHeight - container.clientHeight;
  container.scrollTop = Math.max(0, Math.min(maxScroll, container.scrollTop + cssDelta));
}
