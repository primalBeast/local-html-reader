import { describe, expect, it } from 'vitest';
import { emptyAnchor } from './anchor';
import {
  UNTAGGED_FOLDER_KEY,
  bookmarkTreeStorageKey,
  groupBookmarks,
  groupBookmarksByTag,
  loadBookmarkTreePrefs,
  migrateBookmarkView,
  normalizeBookmarkView,
  saveBookmarkTreePrefs,
  type Bookmark,
  type BookmarkTreeStorage,
} from './bookmarksApi';

const bm = (id: string, rel: string, tags: string[], fraction = 0): Bookmark =>
  ({
    id,
    root_id: 'r',
    rel,
    kind: 'spot',
    label: id,
    note: '',
    tags,
    anchor: { ...emptyAnchor(), fraction },
    status: 'exact',
    stored_status: 'exact',
    created_at: '',
    updated_at: '',
    doc: { exists: true, root_path: '/docs', size: 0, mtime: 0 },
  }) as Bookmark;

const rows = [
  bm('a', 'b.html', ['work', 'todo'], 0.5),
  bm('b', 'a.html', ['Work']),
  bm('c', 'c.html', []),
  bm('d', 'a.html', ['archive'], 0.2),
  bm('e', 'z.html', ['todo']),
];

describe('groupBookmarksByTag', () => {
  it('makes one folder per tag, A to Z ignoring case, with counts', () => {
    const f = groupBookmarksByTag(rows, []);
    expect(f.map((x) => x.label)).toEqual(['archive', 'todo', 'work', 'Untagged']);
    expect(f.map((x) => x.items.length)).toEqual([1, 2, 2, 1]);
  });

  it('lists a bookmark with several tags in each of its folders', () => {
    const f = groupBookmarksByTag(rows, []);
    const inFolder = (label: string) => f.find((x) => x.label === label)!.items.map((b) => b.id);
    expect(inFolder('work')).toContain('a');
    expect(inFolder('todo')).toContain('a');
    expect(f.filter((x) => x.items.some((b) => b.id === 'a')).length).toBe(2);
  });

  it('merges tags that differ only by case into one folder', () => {
    const f = groupBookmarksByTag(rows, []);
    expect(f.find((x) => x.label.toLowerCase() === 'work')!.items.map((b) => b.id).sort()).toEqual(['a', 'b']);
    expect(f.filter((x) => x.label.toLowerCase() === 'work').length).toBe(1);
  });

  it('puts untagged bookmarks last, even when a tag sorts after "Untagged"', () => {
    const f = groupBookmarksByTag([bm('x', 'x.html', []), bm('y', 'y.html', ['zebra'])], []);
    expect(f.map((x) => x.key)).toEqual(['tag:zebra', UNTAGGED_FOLDER_KEY]);
    expect(f[1].untagged).toBe(true);
  });

  it('has no Untagged folder when everything is tagged, and no folders when empty', () => {
    expect(groupBookmarksByTag([bm('x', 'x', ['t'])], []).some((x) => x.untagged)).toBe(false);
    expect(groupBookmarksByTag([], [])).toEqual([]);
  });

  it('sorts bookmarks inside a folder by document, then position', () => {
    const f = groupBookmarksByTag([bm('p', 'b.html', ['t'], 0.9), bm('q', 'b.html', ['t'], 0.1), bm('r', 'a.html', ['t'], 0.5)], []);
    expect(f[0].items.map((b) => b.id)).toEqual(['r', 'q', 'p']);
  });

  it('the tag-chip filter still applies: a bookmark needs every chosen tag', () => {
    const f = groupBookmarksByTag(rows, ['work']);
    expect(f.map((x) => x.label)).toEqual(['todo', 'work']);
    expect(f.find((x) => x.label === 'work')!.items.map((b) => b.id).sort()).toEqual(['a', 'b']);
    expect(f.find((x) => x.label === 'todo')!.items.map((b) => b.id)).toEqual(['a']);
    const both = groupBookmarksByTag(rows, ['work', 'todo']);
    expect(both.map((x) => x.label)).toEqual(['todo', 'work']);
    expect(both.every((x) => x.items.length === 1)).toBe(true);
    expect(groupBookmarksByTag(rows, ['nope'])).toEqual([]);
  });

  it('does not change the grouped-by-document view', () => {
    const g = groupBookmarks(rows, []);
    expect(g.map((x) => x.rel)).toEqual(['a.html', 'b.html', 'c.html', 'z.html']);
  });
});

function memoryStorage(): BookmarkTreeStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe('tree view setting', () => {
  it('defaults to off with nothing open', () => {
    expect(loadBookmarkTreePrefs(memoryStorage(), 'p1')).toEqual({ enabled: false, openFolders: [] });
  });

  it('saves and loads the checkbox and the open folders', () => {
    const st = memoryStorage();
    saveBookmarkTreePrefs(st, 'p1', { enabled: true, openFolders: ['tag:todo', UNTAGGED_FOLDER_KEY] });
    expect(loadBookmarkTreePrefs(st, 'p1')).toEqual({ enabled: true, openFolders: ['tag:todo', 'untagged'] });
    expect(st.data.has(bookmarkTreeStorageKey('p1'))).toBe(true);
  });

  it('keeps each project separate', () => {
    const st = memoryStorage();
    saveBookmarkTreePrefs(st, 'p1', { enabled: true, openFolders: ['tag:a'] });
    saveBookmarkTreePrefs(st, 'p2', { enabled: false, openFolders: ['tag:b'] });
    expect(loadBookmarkTreePrefs(st, 'p1')).toEqual({ enabled: true, openFolders: ['tag:a'] });
    expect(loadBookmarkTreePrefs(st, 'p2')).toEqual({ enabled: false, openFolders: ['tag:b'] });
    expect(loadBookmarkTreePrefs(st, 'p3').enabled).toBe(false);
  });

  it('moves a local tree choice onto a server view that is still the default', () => {
    const local = { enabled: true, openFolders: ['tag:todo', 'untagged'] };
    expect(migrateBookmarkView({ tree: false, open_tags: [] }, local)).toEqual({
      view: { tree: true, open_tags: ['tag:todo', 'untagged'] },
      write: true,
    });
    expect(migrateBookmarkView({ tree: false, open_tags: ['tag:a'] }, local)).toEqual({
      view: { tree: false, open_tags: ['tag:a'] },
      write: false,
    });
    expect(migrateBookmarkView(normalizeBookmarkView(undefined), null)).toEqual({
      view: { tree: false, open_tags: [] },
      write: false,
    });
    expect(normalizeBookmarkView({ tree: true, open_tags: ['tag:a', 3, ''] })).toEqual({
      tree: true,
      open_tags: ['tag:a'],
    });
  });

  it('shrugs off damaged or odd stored values', () => {
    const st = memoryStorage();
    st.setItem(bookmarkTreeStorageKey('p'), '{not json');
    expect(loadBookmarkTreePrefs(st, 'p')).toEqual({ enabled: false, openFolders: [] });
    st.setItem(bookmarkTreeStorageKey('p'), JSON.stringify({ enabled: 'yes', openFolders: ['tag:a', 3, null] }));
    expect(loadBookmarkTreePrefs(st, 'p')).toEqual({ enabled: false, openFolders: ['tag:a'] });
    const broken: BookmarkTreeStorage = { getItem: () => { throw new Error('blocked'); }, setItem: () => undefined };
    expect(loadBookmarkTreePrefs(broken, 'p').enabled).toBe(false);
  });
});
