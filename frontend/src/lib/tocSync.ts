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
 * Visual pixels to add to the TOC scroller for `scrollIntoView({ block: 'nearest' })`.
 * 0 when the item is already fully visible, or already covers the pane.
 */
export function nearestScrollDelta(container: TocBox, item: TocBox): number {
  const tops = [container.top, container.bottom, item.top, item.bottom];
  if (!tops.every((n) => Number.isFinite(n))) return 0;
  if (item.top >= container.top && item.bottom <= container.bottom) return 0;
  const above = container.top - item.top;
  const below = item.bottom - container.bottom;
  if (above > 0 && below > 0) return 0;
  if (above > 0) return -above;
  if (below > 0) return below;
  return 0;
}

/** Visual delta to CSS `scrollTop` units. Scale 1 when a size is missing. */
function visualToCss(visualDelta: number, visualHeight: number, cssHeight: number): number {
  if (!Number.isFinite(visualDelta)) return visualDelta;
  if (!Number.isFinite(visualHeight) || visualHeight <= 0) return visualDelta;
  if (!Number.isFinite(cssHeight) || cssHeight <= 0) return visualDelta;
  return visualDelta / (visualHeight / cssHeight);
}

/**
 * Bring `item` into `container` the way `scrollIntoView({ block: 'nearest' })` would,
 * changing only `container.scrollTop`. The document and other scrollers stay put.
 */
export function scrollIntoContainer(container: HTMLElement, item: HTMLElement): void {
  const pane = container.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  const visualDelta = nearestScrollDelta(
    { top: pane.top, bottom: pane.bottom, height: pane.height },
    { top: box.top, bottom: box.bottom, height: box.height },
  );
  if (!Number.isFinite(visualDelta) || Math.abs(visualDelta) < 1) return;
  const cssHeight = container.offsetHeight || container.clientHeight;
  container.scrollTop = Math.max(0, container.scrollTop + visualToCss(visualDelta, pane.height, cssHeight));
}
