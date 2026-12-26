// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount, type Component } from 'svelte';
import { emptyAnchor } from './anchor';
import BookmarksPanel from './BookmarksPanel.svelte';
import { BOOKMARKS_READ_ONLY_NOTICE, type Bookmark } from './bookmarksApi';

const bm = (id: string, rel: string, tags: string[], status: Bookmark['status'] = 'exact'): Bookmark =>
  ({
    id,
    root_id: 'r',
    rel,
    kind: 'spot',
    label: id,
    note: 'a note',
    tags,
    anchor: { ...emptyAnchor(), fraction: 0.2 },
    status,
    stored_status: status,
    created_at: '',
    updated_at: '',
    doc: { exists: true, root_path: '/docs', size: 10, mtime: 1 },
  }) as Bookmark;

const noop = () => undefined;

function render(extra: Record<string, unknown> = {}) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props = {
    bookmarks: [bm('Hello', 'guides/notes.html', ['work'], 'approximate')],
    tags: ['work'],
    recent: [],
    selectedTags: [],
    treeView: false,
    openTags: [] as string[],
    readOnly: false,
    onToggleTag: noop,
    onOpenBookmark: noop,
    onOpenRecent: noop,
    onEdit: noop,
    onDelete: noop,
    onConfirm: noop,
    onSetTreeView: noop,
    onToggleFolder: noop,
    ...extra,
  };
  const app = mount(BookmarksPanel as unknown as Component, { target, props });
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

describe('bookmark rows', () => {
  it('hides the short file name in the list and keeps it in the tree', async () => {
    const list = render();
    expect(list.target.querySelector('.bm-doc-short')).toBeNull();
    expect(list.target.querySelector('.bm-doc')?.textContent).toContain('notes.html');
    await list.destroy();

    const tree = render({ treeView: true, openTags: ['tag:work'] });
    expect(tree.target.querySelector('.bm-doc-short')?.textContent).toBe('notes.html');
    expect(tree.target.querySelector('.bm-doc')).toBeNull();
    await tree.destroy();
  });

  it('shows a read-only notice and disables create and edit', async () => {
    const view = render({ readOnly: true });
    expect(view.target.querySelector('.bm-readonly')?.textContent).toBe(BOOKMARKS_READ_ONLY_NOTICE);
    const box = view.target.querySelector('.bm-tree-toggle') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    await tick();
    (view.target.querySelector('.bm-chevron') as HTMLButtonElement).click();
    await tick();
    expect(view.target.textContent).not.toContain('Edit');
    expect(view.target.textContent).not.toContain('Delete');
    expect(view.target.querySelector('.bm-confirm')).toBeNull();
    await view.destroy();
  });

  it('expands a bookmark from its chevron without opening it', async () => {
    let opened = 0;
    const view = render({ onOpenBookmark: () => { opened += 1; } });
    const chevron = view.target.querySelector('.bm-chevron') as HTMLButtonElement;
    expect(chevron.getAttribute('aria-expanded')).toBe('false');
    expect(chevron.getAttribute('aria-label')).toBe('Show note and actions');
    expect(chevron.querySelector('svg.twist-icon')?.getAttribute('width')).toBe('16');
    let bubbled = 0;
    view.target.addEventListener('click', () => { bubbled += 1; });
    await tick();
    chevron.click();
    await tick();
    expect(bubbled).toBe(0);
    expect(opened).toBe(0);
    expect(chevron.getAttribute('aria-expanded')).toBe('true');
    expect(view.target.querySelector('.bm-note')?.textContent).toContain('a note');
    await view.destroy();
  });

  it('marks a tag folder expanded and draws the caret', async () => {
    let toggled = '';
    const view = render({
      treeView: true,
      openTags: ['tag:work'],
      onToggleFolder: (key: string) => { toggled = key; },
    });
    const head = view.target.querySelector('.bm-folder-head') as HTMLButtonElement;
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(head.getAttribute('title')).toBe('Collapse');
    expect(head.querySelector('svg.twist-icon.open')).not.toBeNull();
    head.click();
    expect(toggled).toBe('tag:work');
    await view.destroy();
  });
});
