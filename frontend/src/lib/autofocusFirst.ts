import { tick } from 'svelte';

const TEXT_CONTROL =
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="image"]):not(:disabled), textarea:not(:disabled)';

export type AutofocusOptions = { select?: boolean };

export function firstTextControl(root: ParentNode | null | undefined): HTMLInputElement | HTMLTextAreaElement | null {
  if (!root || typeof root.querySelector !== 'function') return null;
  const el = root.querySelector(TEXT_CONTROL);
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el;
  return null;
}

/** Focus the first text control. `select` highlights existing text so typing replaces it. */
export function focusFirstTextControl(root: ParentNode | null | undefined, options?: AutofocusOptions): boolean {
  const el = firstTextControl(root);
  if (!el) return false;
  el.focus();
  if (options?.select) {
    try {
      el.select();
    } catch {
      /* number inputs and detached nodes can refuse select() */
    }
  }
  return true;
}

/**
 * Svelte action for a dialog. Focuses its first text control once the dialog is open.
 * A dialog with no text control is left alone.
 */
export function autofocusFirst(node: HTMLElement, options?: AutofocusOptions) {
  let cancelled = false;
  const select = Boolean(options?.select);
  void tick().then(() => {
    if (cancelled) return;
    queueMicrotask(() => {
      if (cancelled) return;
      requestAnimationFrame(() => {
        if (cancelled) return;
        focusFirstTextControl(node, { select });
      });
    });
  });
  return {
    destroy() {
      cancelled = true;
    },
  };
}
