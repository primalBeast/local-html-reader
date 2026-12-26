// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount, type Component } from 'svelte';
import type { TreeNode } from './api';
import Tree from './Tree.svelte';

const nodes: TreeNode[] = [
  {
    name: 'guides',
    rel: 'guides',
    kind: 'dir',
    root_id: 'r',
    root_path: '/docs',
    children: [
      {
        name: 'notes.html',
        rel: 'guides/notes.html',
        kind: 'file',
        root_id: 'r',
        root_path: '/docs',
        size: 2048,
        match_count: 3,
      },
    ],
  },
];

function render(extra: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props = {
    nodes,
    selected: null,
    onOpen: () => undefined,
    ...extra,
  };
  const app = mount(Tree as unknown as Component, { target, props });
  return {
    target,
    async destroy() {
      await unmount(app);
      target.remove();
    },
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('tree disclosure controls', () => {
  it('collapses a folder without opening a file, and lines leaf labels up with a spacer', async () => {
    let opened = 0;
    const view = render({ onOpen: () => { opened += 1; } });
    const twist = view.target.querySelector('.twist') as HTMLButtonElement;
    expect(twist.getAttribute('aria-expanded')).toBe('true');
    expect(twist.getAttribute('aria-label')).toBe('Collapse');
    expect(twist.getAttribute('title')).toBe('Collapse');
    expect(twist.querySelector('svg.twist-icon')?.getAttribute('width')).toBe('16');
    expect(view.target.querySelector('.tree-row.file .twist-spacer')).not.toBeNull();
    expect(view.target.querySelector('.tree-row.dir .twist-spacer')).toBeNull();
    expect(view.target.querySelector('.tree-row.file')?.getAttribute('style')).toContain('padding-left: 22px');

    let bubbled = 0;
    view.target.querySelector('.tree')?.addEventListener('click', () => { bubbled += 1; });
    await tick();
    twist.click();
    await tick();
    expect(bubbled).toBe(0);
    expect(opened).toBe(0);
    expect(twist.getAttribute('aria-expanded')).toBe('false');
    expect(twist.getAttribute('aria-label')).toBe('Expand');
    expect(view.target.querySelector('.tree-row.file')).toBeNull();
    await view.destroy();
  });

  it('toggles search hits from the arrow and still opens the file from the row', async () => {
    let opened = 0;
    let toggled = 0;
    const view = render({
      hitsActive: true,
      onOpen: () => { opened += 1; },
      onToggleHits: () => { toggled += 1; },
    });
    expect(view.target.querySelector('.twist-spacer')).toBeNull();
    const toggle = view.target.querySelector('.hits-toggle') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Show hits');
    expect(toggle.querySelector('svg.twist-icon')?.getAttribute('height')).toBe('16');
    let bubbled = 0;
    view.target.querySelector('.tree')?.addEventListener('click', () => { bubbled += 1; });
    await tick();
    toggle.click();
    await tick();
    expect(bubbled).toBe(0);
    expect(toggled).toBe(1);
    expect(opened).toBe(0);
    (view.target.querySelector('.tree-row.file') as HTMLButtonElement).click();
    expect(opened).toBe(1);
    await view.destroy();
  });
});
