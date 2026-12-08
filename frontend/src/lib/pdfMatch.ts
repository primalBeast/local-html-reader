/**
 * Map a server PDF hit onto pdf.js page match lists.
 *
 * `page` is 1-based. `pageIndex` is the 0-based position of that hit among the
 * hits on its page (`page_index` from /api/hits). `pageMatches[i]` is the
 * match list PDFFindController keeps for 0-based page i.
 */
export type PdfMatchTarget = { pageIdx: number; matchIdx: number };

export function pdfMatchTarget(
  pageMatches: ReadonlyArray<readonly unknown[] | undefined> | null | undefined,
  page: number,
  pageIndex: number,
): PdfMatchTarget | null {
  if (!pageMatches) return null;
  if (!Number.isInteger(page) || page < 1) return null;
  if (!Number.isInteger(pageIndex) || pageIndex < 0) return null;
  const pageIdx = page - 1;
  const matches = pageMatches[pageIdx];
  if (!matches || pageIndex >= matches.length) return null;
  return { pageIdx, matchIdx: pageIndex };
}

export type PdfFindProgress = {
  pageMatches: ReadonlyArray<readonly unknown[] | undefined> | null | undefined;
  dirty?: boolean;
  pendingPages?: Iterable<number> | null;
  /** Page the find walk is waiting on, or null when it is not waiting. */
  resumePageIdx?: number | null;
  pageCount?: number;
};

function pendingHas(pending: Iterable<number> | null | undefined, pageIdx: number): boolean {
  if (!pending) return false;
  if (pending instanceof Set) return pending.has(pageIdx);
  for (const value of pending) {
    if (value === pageIdx) return true;
  }
  return false;
}

function pendingCount(pending: Iterable<number> | null | undefined): number {
  if (!pending) return 0;
  if (pending instanceof Set) return pending.size;
  let count = 0;
  for (const _value of pending) count += 1;
  return count;
}

/** True when this page's match list will not be rewritten by the in-progress find. */
export function pdfPageMatchesReady(progress: PdfFindProgress, page: number): boolean {
  if (progress.dirty) return false;
  if (!Number.isInteger(page) || page < 1) return false;
  const pageIdx = page - 1;
  if (pendingHas(progress.pendingPages, pageIdx)) return false;
  const resume = progress.resumePageIdx;
  if (typeof resume === 'number' && resume <= pageIdx) return false;
  return Array.isArray(progress.pageMatches?.[pageIdx]);
}

/** True when every page has a match list and nothing is still queued. */
export function pdfFindSettled(progress: PdfFindProgress): boolean {
  if (progress.dirty) return false;
  if (typeof progress.resumePageIdx === 'number') return false;
  if (pendingCount(progress.pendingPages) > 0) return false;
  const count = progress.pageCount ?? 0;
  if (!Number.isInteger(count) || count <= 0) return false;
  const pages = progress.pageMatches;
  if (!pages || pages.length < count) return false;
  for (let i = 0; i < count; i += 1) {
    if (!Array.isArray(pages[i])) return false;
  }
  return true;
}
