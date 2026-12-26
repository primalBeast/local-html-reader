import type { Action } from 'svelte/action';

/** Click handler that runs on the element, before the event reaches a parent row. */
export const press: Action<HTMLElement, (event: MouseEvent) => void> = (node, fn) => {
  let handler = fn;
  const listener = (event: MouseEvent) => {
    event.stopPropagation();
    handler?.(event);
  };
  node.addEventListener('click', listener, true);
  return {
    update(next) {
      handler = next;
    },
    destroy() {
      node.removeEventListener('click', listener, true);
    },
  };
};
