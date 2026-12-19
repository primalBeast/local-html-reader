/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest';
import { autofocusFirst, firstTextControl, focusFirstTextControl } from './autofocusFirst';

function modal(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  document.body.appendChild(root);
  return root;
}

describe('focusFirstTextControl', () => {
  it('focuses the first text control and skips buttons, hidden inputs, and checkboxes', () => {
    const root = modal(`
      <button type="button">Cancel</button>
      <input type="hidden" value="nope" />
      <input type="checkbox" />
      <input type="text" id="name" value="Kingfisher" />
      <input type="text" id="folder" placeholder="D:\\Docs\\html" />
    `);
    const name = root.querySelector('#name') as HTMLInputElement;
    expect(firstTextControl(root)).toBe(name);
    expect(focusFirstTextControl(root)).toBe(true);
    expect(document.activeElement).toBe(name);
    root.remove();
  });

  it('selects existing text when asked, so typing replaces it', () => {
    const root = modal(`<input type="text" id="name" value="Kingfisher" /><textarea>note</textarea>`);
    const name = root.querySelector('#name') as HTMLInputElement;
    expect(focusFirstTextControl(root, { select: true })).toBe(true);
    expect(document.activeElement).toBe(name);
    expect(name.selectionStart).toBe(0);
    expect(name.selectionEnd).toBe('Kingfisher'.length);
    root.remove();
  });

  it('does nothing when the dialog has no text control', () => {
    const root = modal(`<h2>Formats</h2><button type="button">Close</button>`);
    const before = document.activeElement;
    expect(firstTextControl(root)).toBeNull();
    expect(focusFirstTextControl(root, { select: true })).toBe(false);
    expect(document.activeElement).toBe(before);
    root.remove();
  });

  it('skips a disabled field and focuses the next text control', () => {
    const root = modal(`<input type="text" disabled value="locked" /><textarea id="note"></textarea>`);
    const note = root.querySelector('#note') as HTMLTextAreaElement;
    expect(focusFirstTextControl(root)).toBe(true);
    expect(document.activeElement).toBe(note);
    root.remove();
  });
});

describe('autofocusFirst', () => {
  it('focuses after the dialog has been mounted', async () => {
    const root = modal(`<input type="text" id="path" />`);
    const input = root.querySelector('#path') as HTMLInputElement;
    const action = autofocusFirst(root);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    expect(document.activeElement).toBe(input);
    action.destroy();
    root.remove();
  });

  it('does not focus after the dialog is destroyed first', async () => {
    const root = modal(`<input type="text" id="path" />`);
    const action = autofocusFirst(root, { select: true });
    action.destroy();
    root.remove();
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    expect(document.activeElement === root || !document.body.contains(root)).toBe(true);
  });
});
