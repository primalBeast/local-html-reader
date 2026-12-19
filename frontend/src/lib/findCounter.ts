/**
 * Right-pane search counter ("x / n") and the iframe-load guard around it.
 * The iframe's first load is about:blank, before srcdoc is ready. That load
 * must not search or clear a hit the user just clicked.
 */

export function shouldAcceptIframeLoad(
  selected: { root_id: string; rel: string } | null | undefined,
  isPdf: boolean,
  readyKey: string | null | undefined,
): boolean {
  if (!selected || isPdf || !readyKey) return false;
  return readyKey === `${selected.root_id}:${selected.rel}`;
}

/** `index` is 0-based. An empty mark list is "0 / 0". */
export function findCounterLabel(index: number, count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0 / 0';
  const total = Math.floor(count);
  const raw = Number.isFinite(index) ? Math.trunc(index) : 0;
  const wrapped = ((raw % total) + total) % total;
  return `${wrapped + 1} / ${total}`;
}
