import { describe, expect, it } from 'vitest';
import {
  binFractions,
  documentMarkFraction,
  markerLanes,
  matchCharOffset,
  pdfMatchYFraction,
} from './searchMarkers';

describe('documentMarkFraction', () => {
  it('uses the taller of the document and body scroll heights', () => {
    expect(documentMarkFraction(100, 50, 400, 200)).toBe(150 / 400);
    expect(documentMarkFraction(0, 0, 0, 0)).toBe(0);
    expect(documentMarkFraction(500, 500, 100, 100)).toBe(1);
  });
});

describe('binFractions', () => {
  it('dedupes hits that share a 2px row and stays within the track', () => {
    const fractions = [0, 0.004, 0.009, 0.5, 0.5, 1, Number.NaN];
    const binned = binFractions(fractions, 100, 2);
    expect(binned.length).toBeLessThanOrEqual(Math.ceil(100 / 2));
    expect(binned.length).toBe(3);
    expect(binned[0]).toBeCloseTo(0.01, 5);
    expect(binned[1]).toBeCloseTo(0.51, 5);
    expect(binned[2]).toBeCloseTo(0.99, 5);
  });

  it('collapses thousands of hits to one tick per bucket', () => {
    const fractions = Array.from({ length: 5000 }, (_, i) => i / 4999);
    const binned = binFractions(fractions, 200, 2);
    expect(binned.length).toBeLessThanOrEqual(100);
    expect(binned.length).toBeGreaterThan(50);
  });
});

describe('markerLanes', () => {
  it('splits the track when both layers have hits and uses the full width otherwise', () => {
    expect(markerLanes(true, true)).toEqual({
      list: { x: 0, width: 0.5 },
      page: { x: 0.5, width: 0.5 },
    });
    expect(markerLanes(true, false)).toEqual({ list: { x: 0, width: 1 }, page: null });
    expect(markerLanes(false, true)).toEqual({ list: null, page: { x: 0, width: 1 } });
    expect(markerLanes(false, false)).toEqual({ list: null, page: null });
  });
});

describe('pdf match fractions', () => {
  it('reads a character offset from a number or a match object', () => {
    expect(matchCharOffset(12)).toBe(12);
    expect(matchCharOffset({ index: 4, length: 3 })).toBe(4);
    expect(matchCharOffset(-2)).toBe(0);
    expect(matchCharOffset(null)).toBe(0);
  });

  it('places a measured match by page box and character offset', () => {
    expect(
      pdfMatchYFraction({
        pageTop: 100,
        pageHeight: 200,
        charOffset: 50,
        textLength: 100,
        scrollHeight: 1000,
        pageIdx: 0,
        numPages: 4,
      }),
    ).toBeCloseTo(0.2, 5);
  });

  it('falls back to the middle of the page when the page is not measured', () => {
    expect(
      pdfMatchYFraction({
        pageTop: null,
        pageHeight: null,
        charOffset: 10,
        textLength: 40,
        scrollHeight: 0,
        pageIdx: 1,
        numPages: 4,
      }),
    ).toBeCloseTo(1.5 / 4, 5);
  });
});
