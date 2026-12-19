import { describe, expect, it } from 'vitest';
import { findCounterLabel, shouldAcceptIframeLoad } from './findCounter';

const file = { root_id: 'root', rel: 'guide/index.html' };
const key = 'root:guide/index.html';

describe('shouldAcceptIframeLoad', () => {
  it('ignores about:blank, a pdf, and a document that is not the one loading', () => {
    expect(shouldAcceptIframeLoad(file, false, null)).toBe(false);
    expect(shouldAcceptIframeLoad(file, false, undefined)).toBe(false);
    expect(shouldAcceptIframeLoad(file, false, '')).toBe(false);
    expect(shouldAcceptIframeLoad(file, true, key)).toBe(false);
    expect(shouldAcceptIframeLoad(null, false, key)).toBe(false);
    expect(shouldAcceptIframeLoad(file, false, 'root:other.html')).toBe(false);
  });

  it('accepts the load only after readyKey matches the open HTML file', () => {
    expect(shouldAcceptIframeLoad(file, false, key)).toBe(true);
  });
});

describe('first hit click counter', () => {
  it('keeps the clicked hit across an ignored about:blank load, then shows x/n', () => {
    const pendingIndex = 4;
    const markCount = 10;
    const blank = shouldAcceptIframeLoad(file, false, null);
    expect(blank).toBe(false);
    // The ignored load does not search, so the pending index is still 4
    // when the real document arrives.
    const ready = shouldAcceptIframeLoad(file, false, key);
    expect(ready).toBe(true);
    expect(findCounterLabel(pendingIndex, markCount)).toBe('5 / 10');
    expect(findCounterLabel(0, markCount)).toBe('1 / 10');
  });

  it('shows 0/0 when the document has no marks yet', () => {
    expect(findCounterLabel(4, 0)).toBe('0 / 0');
  });
});
