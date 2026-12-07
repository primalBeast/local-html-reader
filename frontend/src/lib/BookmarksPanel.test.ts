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
    (view.target.querySelector('.bm-chevron') as HTMLButtonElement).click();
    await tick();
    expect(view.target.textContent).not.toContain('Edit');
    expect(view.target.textContent).not.toContain('Delete');
    expect(view.target.querySelector('.bm-confirm')).toBeNull();
    await view.destroy();
  });
});
