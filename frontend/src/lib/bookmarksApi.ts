import type { Anchor, BookmarkKind, BookmarkStatus, ReadingPosition } from './anchor';

/** Shown in the Bookmarks pane when the file was written by a newer app. */
export const BOOKMARKS_READ_ONLY_NOTICE =
  'These bookmarks were saved by a newer version of Local HTML Reader. You can open them, but this copy will not change them.';

export type BookmarkView = {
  tree: boolean;
  /** Open folder keys (`tag:<name>` or `untagged`). */
  open_tags: string[];
};

export type DocInfo = { exists: boolean; root_path: string; size: number; mtime: number };

export type Bookmark = {
  id: string;
  root_id: string;
  rel: string;
  kind: BookmarkKind;
  label: string;
  note: string;
  tags: string[];
  anchor: Anchor;
  /** Shown status. `missing` comes from the server when the file is gone. */
  status: BookmarkStatus;
  stored_status: BookmarkStatus;
  created_at: string;
  updated_at: string;
  doc: DocInfo;
};

export type ReadingPositionRow = ReadingPosition & {
  root_id: string;
  rel: string;
  updated_at: string;
  doc: DocInfo;
};

export type NewBookmark = {
  root_id: string;
  rel: string;
  kind: BookmarkKind;
  label: string;
  note: string;
  tags: string[];
  anchor: Anchor;
  status?: BookmarkStatus;
};

export type BookmarkPatch = Partial<Pick<Bookmark, 'label' | 'note' | 'tags' | 'status' | 'anchor'>> & {
  kind?: BookmarkKind;
};

function base(slug: string): string {
  return `/api/projects/${encodeURIComponent(slug)}`;
}

function relPath(rootId: string, rel: string): string {
  return `${encodeURIComponent(rootId)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = await res.json();
      if (body && typeof body.detail === 'string') detail = body.detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
}

export const bookmarksApi = {
  list: (slug: string) =>
    call<{ bookmarks: Bookmark[]; tags: string[]; bookmarks_epoch: number; view?: BookmarkView; read_only?: boolean }>(
      `${base(slug)}/bookmarks`,
    ),
  create: (slug: string, body: NewBookmark) =>
    call<Bookmark>(`${base(slug)}/bookmarks`, { method: 'POST', body: JSON.stringify(body) }),
  update: (slug: string, id: string, body: BookmarkPatch) =>
    call<Bookmark>(`${base(slug)}/bookmarks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  /** Tree view and open tag folders. Does not bump bookmarks_epoch. */
  saveView: (slug: string, view: BookmarkView) =>
    call<{ view: BookmarkView }>(`${base(slug)}/bookmarks/view`, {
      method: 'PATCH',
      body: JSON.stringify({ tree: view.tree === true, open_tags: view.open_tags }),
    }),
  remove: (slug: string, id: string) =>
    call<{ ok: boolean }>(`${base(slug)}/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  recent: (slug: string, n = 10) => call<{ positions: ReadingPositionRow[] }>(`${base(slug)}/positions?recent=${n}`),
  position: (slug: string, rootId: string, rel: string) =>
    call<{ position: ReadingPositionRow | null }>(`${base(slug)}/positions/${relPath(rootId, rel)}`),
  /** keepalive lets the save finish while the window closes. */
  savePosition: (
    slug: string,
    rootId: string,
    rel: string,
    pos: ReadingPosition,
    keepalive = false,
  ) =>
    fetch(`${base(slug)}/positions/${relPath(rootId, rel)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pos),
      keepalive,
    }),
};

/** True when the bookmark carries every selected tag (case-insensitive). An empty filter matches all. */
export function bookmarkHasTags(b: Pick<Bookmark, 'tags'>, selectedTags: string[]): boolean {
  if (selectedTags.length === 0) return true;
  const tags = b.tags.map((t) => t.toLowerCase());
  return selectedTags.every((t) => tags.includes(t.toLowerCase()));
}

/** Bookmarks grouped by document, filtered to those that carry every selected tag. */
export function groupBookmarks(
  rows: Bookmark[],
  selectedTags: string[],
): { key: string; root_id: string; rel: string; missing: boolean; items: Bookmark[] }[] {
  const groups = new Map<string, { key: string; root_id: string; rel: string; missing: boolean; items: Bookmark[] }>();
  for (const b of rows) {
    if (!bookmarkHasTags(b, selectedTags)) continue;
    const key = `${b.root_id}:${b.rel}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, root_id: b.root_id, rel: b.rel, missing: !b.doc?.exists, items: [] };
      groups.set(key, g);
    }
    g.items.push(b);
  }
  const out = [...groups.values()];
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  for (const g of out) g.items.sort((a, b) => (a.anchor.fraction ?? 0) - (b.anchor.fraction ?? 0));
  return out;
}

/** Folder key for bookmarks with no usable tags. Always rendered last, never sorted in with real tags. */
export const UNTAGGED_FOLDER_KEY = 'untagged';

/** Stable folder id for a tag. Case and surrounding space do not make a second folder. */
export function tagFolderKey(tag: string): string {
  return `tag:${tag.trim().toLowerCase()}`;
}

export type TagFolder = {
  /** `tag:<lower-case name>` or `untagged`. This is what we persist as an open folder. */
  key: string;
  label: string;
  untagged: boolean;
  items: Bookmark[];
};

function sortFolderItems(items: Bookmark[]): void {
  items.sort((a, b) => {
    const rel = a.rel.localeCompare(b.rel, 'en', { sensitivity: 'base' });
    if (rel) return rel;
    const frac = (a.anchor?.fraction ?? 0) - (b.anchor?.fraction ?? 0);
    if (frac) return frac;
    return a.id.localeCompare(b.id);
  });
}

/**
 * One folder per tag, A to Z (case-insensitive). A bookmark is listed under every
 * tag it has. Bookmarks with no tags go in a single "Untagged" folder at the bottom.
 * The tag-chip filter still applies: a bookmark must carry every selected tag.
 */
export function groupBookmarksByTag(rows: Bookmark[], selectedTags: string[]): TagFolder[] {
  const folders = new Map<string, TagFolder>();
  const untagged: Bookmark[] = [];
  for (const b of rows) {
    if (!bookmarkHasTags(b, selectedTags)) continue;
    const seen = new Set<string>();
    let tagged = false;
    for (const raw of b.tags) {
      const label = raw.trim();
      if (!label) continue;
      const key = tagFolderKey(label);
      if (seen.has(key)) continue;
      seen.add(key);
      tagged = true;
      let folder = folders.get(key);
      if (!folder) {
        folder = { key, label, untagged: false, items: [] };
        folders.set(key, folder);
      }
      folder.items.push(b);
    }
    if (!tagged) untagged.push(b);
  }
  const out = [...folders.values()].sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
  for (const folder of out) sortFolderItems(folder.items);
  if (untagged.length) {
    sortFolderItems(untagged);
    out.push({ key: UNTAGGED_FOLDER_KEY, label: 'Untagged', untagged: true, items: untagged });
  }
  return out;
}

export type BookmarkTreePrefs = {
  enabled: boolean;
  /** Open folder keys (`tag:<name>` or `untagged`). Missing keys are closed. */
  openFolders: string[];
};

/** Minimal storage so tests can pass a plain object. The panel passes `localStorage`. */
export type BookmarkTreeStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/**
 * Tree-view checkbox and which tag folders are open.
 * One record per project slug, so opening a folder in one project does not open it in another.
 * Key shape matches the other UI prefs (`lhr.sidebar_width`): `lhr.bookmarks.tree.<slug>`.
 * Value: `{ enabled: boolean, openFolders: string[] }`.
 */
export function bookmarkTreeStorageKey(slug: string): string {
  return `lhr.bookmarks.tree.${slug}`;
}

export function loadBookmarkTreePrefs(storage: BookmarkTreeStorage, slug: string): BookmarkTreePrefs {
  try {
    const raw = storage.getItem(bookmarkTreeStorageKey(slug));
    if (!raw) return { enabled: false, openFolders: [] };
    const data = JSON.parse(raw) as { enabled?: unknown; openFolders?: unknown };
    return {
      enabled: data?.enabled === true,
      openFolders: Array.isArray(data?.openFolders) ? data.openFolders.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return { enabled: false, openFolders: [] };
  }
}

export function saveBookmarkTreePrefs(storage: BookmarkTreeStorage, slug: string, prefs: BookmarkTreePrefs): void {
  storage.setItem(
    bookmarkTreeStorageKey(slug),
    JSON.stringify({
      enabled: prefs.enabled === true,
      openFolders: (prefs.openFolders ?? []).filter((x) => typeof x === 'string'),
    }),
  );
}

export function normalizeBookmarkView(raw: unknown): BookmarkView {
  if (!raw || typeof raw !== 'object') return { tree: false, open_tags: [] };
  const data = raw as { tree?: unknown; open_tags?: unknown };
  const tags = Array.isArray(data.open_tags)
    ? data.open_tags.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : [];
  return { tree: data.tree === true, open_tags: tags };
}

/**
 * One-time move from localStorage. The server wins once it has a tree flag or any
 * open folder. A still-default server view picks up a local choice worth keeping.
 */
export function migrateBookmarkView(
  server: BookmarkView,
  local: BookmarkTreePrefs | null,
): { view: BookmarkView; write: boolean } {
  if (!local) return { view: server, write: false };
  const fromLocal: BookmarkView = {
    tree: local.enabled === true,
    open_tags: (local.openFolders ?? []).filter((x) => typeof x === 'string' && x !== ''),
  };
  const serverDefault = !server.tree && server.open_tags.length === 0;
  const localUseful = fromLocal.tree || fromLocal.open_tags.length > 0;
  if (serverDefault && localUseful) return { view: fromLocal, write: true };
  return { view: server, write: false };
}

/** Parse the tag input: commas or Enter separate; flat, case-insensitive unique. */
export function parseTags(text: string, existing: string[] = []): string[] {
  const out = [...existing];
  for (const raw of text.split(',')) {
    const tag = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (tag && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out;
}
