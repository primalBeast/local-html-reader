import type { Anchor, BookmarkKind, BookmarkStatus } from './anchor';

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

export type ReadingPositionRow = {
  root_id: string;
  rel: string;
  fraction: number;
  progress: number;
  page: number | null;
  page_fraction: number | null;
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
  list: (slug: string) => call<{ bookmarks: Bookmark[]; tags: string[]; bookmarks_epoch: number }>(`${base(slug)}/bookmarks`),
  create: (slug: string, body: NewBookmark) =>
    call<Bookmark>(`${base(slug)}/bookmarks`, { method: 'POST', body: JSON.stringify(body) }),
  update: (slug: string, id: string, body: BookmarkPatch) =>
    call<Bookmark>(`${base(slug)}/bookmarks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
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
    pos: { fraction: number; progress: number; page: number | null; page_fraction: number | null },
    keepalive = false,
  ) =>
    fetch(`${base(slug)}/positions/${relPath(rootId, rel)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pos),
      keepalive,
    }),
};

/** Bookmarks grouped by document, filtered to those that carry every selected tag. */
export function groupBookmarks(
  rows: Bookmark[],
  selectedTags: string[],
): { key: string; root_id: string; rel: string; missing: boolean; items: Bookmark[] }[] {
  const want = selectedTags.map((t) => t.toLowerCase());
  const groups = new Map<string, { key: string; root_id: string; rel: string; missing: boolean; items: Bookmark[] }>();
  for (const b of rows) {
    const tags = b.tags.map((t) => t.toLowerCase());
    if (!want.every((t) => tags.includes(t))) continue;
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

/** Parse the tag input: commas or Enter separate; flat, case-insensitive unique. */
export function parseTags(text: string, existing: string[] = []): string[] {
  const out = [...existing];
  for (const raw of text.split(',')) {
    const tag = raw.replace(/\s+/g, ' ').trim().slice(0, 40);
    if (tag && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out;
}
