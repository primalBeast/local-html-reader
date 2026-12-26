// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mount, unmount, type Component } from 'svelte';
import type { TreeNode } from './api';
import SearchResults from './SearchResults.svelte';

const noop = () => undefined;

function file(name: string, matchCount?: number): TreeNode {
  return {
    name,
    rel: name,
    kind: 'file',
    root_id: 'r',
    root_path: '/docs',
    size: 10,
    mtime: 1,
    ...(matchCount === undefined ? {} : { match_count: matchCount }),
  };
}

function render(extra: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props = {
    nodes: [] as TreeNode[],
    query: '',
    regex: false,
    matchCase: false,
    wholeWord: false,
    context: 'medium',
    allHits: false,
    loading: false,
    noRoots: false,
    searching: false,
    onContext: noop,
    onAllHits: noop,
    onOpen: noop,
    onOpenHit: noop,
    focusSearch: noop,
    ...extra,
  };
  const app = mount(SearchResults as unknown as Component, { target, props });
  return {
    target,
    async destroy() {
      await unmount(app);
      target.remove();
    },
  };
}

function contextRow(target: HTMLElement): HTMLElement | null {
  return target.querySelector('.search-hit-tools');
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('search context row', () => {
  it('hides Context when there is no active search', async () => {
    const idle = render({ nodes: [file('notes.html')] });
    expect(contextRow(idle.target)).toBeNull();
    await idle.destroy();

    const blank = render({ query: '   ', nodes: [file('notes.html', 4)] });
    expect(contextRow(blank.target)).toBeNull();
    await blank.destroy();
  });

  it('hides Context when an active search has no matches', async () => {
    const running = render({ query: 'missing', searching: true, nodes: [] });
    expect(contextRow(running.target)).toBeNull();
    expect(running.target.textContent).toContain('Searching…');
    await running.destroy();

    const finished = render({ query: 'missing', searching: false, nodes: [] });
    expect(contextRow(finished.target)).toBeNull();
    expect(finished.target.textContent).toContain('No documents contain that text.');
    await finished.destroy();

    const filtered = render({
      query: 'missing',
      nodes: [file('skip.txt', 0)],
    });
    expect(contextRow(filtered.target)).toBeNull();
    await filtered.destroy();
  });

  it('shows Context once an active search has at least one match', async () => {
    const view = render({
      query: 'notes',
      searching: true,
      nodes: [file('notes.html', 2)],
    });
    const row = contextRow(view.target);
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('Context:');
    expect(row?.querySelector('.context-select')).not.toBeNull();
    await view.destroy();
  });
});
