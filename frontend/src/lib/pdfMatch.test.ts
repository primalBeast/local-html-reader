import { describe, expect, it } from 'vitest';
import { pdfFindSettled, pdfMatchTarget, pdfPageMatchesReady } from './pdfMatch';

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
