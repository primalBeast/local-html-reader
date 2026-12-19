import { describe, expect, it } from 'vitest';
import { matchOrdinal, pdfFindSettled, pdfMatchTarget, pdfPageMatchesReady, pdfReportedCounts, sumPageMatches } from './pdfMatch';

describe('pdfMatchTarget', () => {
  const pages = [[4], [10, 20, 30], []];

  it('maps (page, page_index) onto that page’s match', () => {
    expect(pdfMatchTarget(pages, 2, 0)).toEqual({ pageIdx: 1, matchIdx: 0 });
    expect(pdfMatchTarget(pages, 2, 1)).toEqual({ pageIdx: 1, matchIdx: 1 });
    expect(pdfMatchTarget(pages, 2, 2)).toEqual({ pageIdx: 1, matchIdx: 2 });
    expect(pdfMatchTarget(pages, 1, 0)).toEqual({ pageIdx: 0, matchIdx: 0 });
  });

  it('returns null when the page or the index is not in the find result', () => {
    expect(pdfMatchTarget(pages, 2, 3)).toBeNull();
    expect(pdfMatchTarget(pages, 3, 0)).toBeNull();
    expect(pdfMatchTarget(pages, 4, 0)).toBeNull();
    expect(pdfMatchTarget(pages, 0, 0)).toBeNull();
    expect(pdfMatchTarget(pages, 2, -1)).toBeNull();
    expect(pdfMatchTarget(null, 1, 0)).toBeNull();
  });
});

describe('pdfReportedCounts', () => {
  const pageMatches = [[4], [10, 20, 30], [8]];

  it('sums matches and reports the selected match as 1-based', () => {
    expect(sumPageMatches(pageMatches)).toBe(5);
    expect(matchOrdinal(pageMatches, { pageIdx: 1, matchIdx: 2 })).toBe(4);
    expect(matchOrdinal(pageMatches, { pageIdx: 0, matchIdx: -1 })).toBe(0);
  });

  it('keeps the selected index when a late event resets current to 1', () => {
    const counts = pdfReportedCounts({
      eventCurrent: 1,
      eventTotal: 1,
      selected: { pageIdx: 1, matchIdx: 2 },
      pageMatches,
      matchesCountTotal: 1,
      preferSelected: true,
    });
    expect(counts).toEqual({ current: 4, total: 5 });
  });

  it('trusts the event when the user is stepping with the find bar', () => {
    expect(
      pdfReportedCounts({
        eventCurrent: 2,
        eventTotal: 5,
        selected: { pageIdx: 1, matchIdx: 2 },
        pageMatches,
        matchesCountTotal: 5,
        preferSelected: false,
      }),
    ).toEqual({ current: 2, total: 5 });
  });

  it('uses the event current when follow is active but nothing is selected yet', () => {
    expect(
      pdfReportedCounts({
        eventCurrent: 1,
        eventTotal: 3,
        selected: { pageIdx: 0, matchIdx: -1 },
        pageMatches,
        matchesCountTotal: 3,
        preferSelected: true,
      }),
    ).toEqual({ current: 1, total: 5 });
  });
});

describe('pdfPageMatchesReady', () => {
  const pageMatches = [[1], [2, 3, 4]];

  it('waits while the find can still rewrite that page', () => {
    expect(pdfPageMatchesReady({ pageMatches, dirty: true }, 2)).toBe(false);
    expect(pdfPageMatchesReady({ pageMatches, pendingPages: new Set([1]) }, 2)).toBe(false);
    expect(pdfPageMatchesReady({ pageMatches, resumePageIdx: 1 }, 2)).toBe(false);
    expect(pdfPageMatchesReady({ pageMatches: [[]], resumePageIdx: 0 }, 1)).toBe(false);
  });

  it('is ready once that page’s list exists and the walk has passed it', () => {
    expect(pdfPageMatchesReady({ pageMatches, resumePageIdx: null }, 2)).toBe(true);
    expect(pdfPageMatchesReady({ pageMatches, resumePageIdx: 2 }, 1)).toBe(true);
    expect(pdfFindSettled({ pageMatches, pageCount: 2, resumePageIdx: null })).toBe(true);
    expect(pdfFindSettled({ pageMatches, pageCount: 3, resumePageIdx: null })).toBe(false);
  });
});
