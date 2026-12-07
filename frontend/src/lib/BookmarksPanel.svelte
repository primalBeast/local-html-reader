<script lang="ts">
  import {
    groupBookmarks,
    groupBookmarksByTag,
    loadBookmarkTreePrefs,
    saveBookmarkTreePrefs,
    type Bookmark,
    type ReadingPositionRow,
  } from './bookmarksApi';
  import { windowsFullPath, windowsRelPath } from './api';

  let {
    projectSlug,
    bookmarks,
    tags,
    recent,
    selectedTags,
    openKey = null,
    onToggleTag,
    onOpenBookmark,
    onOpenRecent,
    onEdit,
    onDelete,
    onConfirm,
  }: {
    projectSlug: string | null;
    bookmarks: Bookmark[];
    tags: string[];
    recent: ReadingPositionRow[];
    selectedTags: string[];
    openKey?: string | null;
    onToggleTag: (tag: string) => void;
    onOpenBookmark: (b: Bookmark) => void;
    onOpenRecent: (p: ReadingPositionRow) => void;
    onEdit: (b: Bookmark) => void;
    onDelete: (b: Bookmark) => void;
    onConfirm: (b: Bookmark) => void;
  } = $props();

  // Tree-view checkbox and open folders are kept per project in localStorage
  // (key lhr.bookmarks.tree.<slug>). It is a per-window view preference, like the
  // sidebar width cache, so it does not need the settings store or the server.
  let treeView = $state(false);
  let openFolders = $state<string[]>([]);
  let loadedFor: string | null = null;
  let expanded = $state<string[]>([]);

  function storage(): Storage | null {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  }

  $effect(() => {
    const slug = projectSlug;
    if (slug === loadedFor) return;
    loadedFor = slug;
    expanded = [];
    const st = storage();
    if (!slug || !st) {
      treeView = false;
      openFolders = [];
      return;
    }
    const prefs = loadBookmarkTreePrefs(st, slug);
    treeView = prefs.enabled;
    openFolders = prefs.openFolders;
  });

  function persist() {
    const st = storage();
    if (!projectSlug || !st) return;
    try {
      saveBookmarkTreePrefs(st, projectSlug, { enabled: treeView, openFolders });
    } catch {
      /* storage full or blocked: the view still works for this session */
    }
  }

  function setTreeView(on: boolean) {
    treeView = on;
    persist();
  }

  function toggleFolder(key: string) {
    openFolders = openFolders.includes(key) ? openFolders.filter((k) => k !== key) : [...openFolders, key];
    persist();
  }

  function toggleExpanded(id: string) {
    expanded = expanded.includes(id) ? expanded.filter((k) => k !== id) : [...expanded, id];
  }

  const groups = $derived(groupBookmarks(bookmarks, selectedTags));
  const folders = $derived(groupBookmarksByTag(bookmarks, selectedTags));
  const visibleCount = $derived(groups.reduce((n, g) => n + g.items.length, 0));

  function baseName(rel: string): string {
    const parts = rel.split('/');
    return parts[parts.length - 1] || rel;
  }

  const STATUS_TEXT: Record<string, string> = {
    exact: 'Exact',
    approximate: 'Approximate: found near a heading, not the exact text. Open it and press Confirm if it is right.',
    changed: 'Changed: the document changed and the passage was not found. Best guess.',
    missing: 'Missing: the document is gone. The bookmark is kept until you delete it.',
  };

  function tooltip(b: Bookmark): string {
    const lines = [b.label, windowsFullPath(b.doc?.root_path || '', b.rel)];
    if (b.kind === 'passage' && b.anchor.quote) lines.push(`“${b.anchor.quote.slice(0, 160)}”`);
    if (b.note) lines.push(`Note: ${b.note.slice(0, 300)}`);
    if (b.tags.length) lines.push(`Tags: ${b.tags.join(', ')}`);
    lines.push(`Status: ${STATUS_TEXT[b.status] ?? b.status}`);
    return lines.join('\n');
  }
</script>

{#snippet bookmarkRow(b: Bookmark)}
  <li class="bm-item">
    <div class="bm-line">
      <button
        type="button"
        class="bm-chevron"
        class:open={expanded.includes(b.id)}
        aria-expanded={expanded.includes(b.id)}
        aria-label={expanded.includes(b.id) ? 'Hide details' : 'Show note and actions'}
        title="Show note and actions"
        onclick={() => toggleExpanded(b.id)}
      >›</button>
      <button type="button" class="bm-row" onclick={() => onOpenBookmark(b)} title={tooltip(b)}>
        <span class="bm-kind" aria-hidden="true">{b.kind === 'passage' ? '❝' : '◆'}</span>
        <span class="bm-label">{b.label}</span>
        <span class="bm-doc-short">{baseName(b.rel)}</span>
        <span class={`bm-dot ${b.status}`} role="img" aria-label={b.status}></span>
      </button>
      {#if b.status === 'approximate' || b.status === 'changed'}
        <button
          type="button"
          class="bm-confirm"
          title="Open it first. If text is selected it becomes the passage; otherwise the bookmark moves to the place shown now."
          onclick={() => onConfirm(b)}
        >Confirm</button>
      {/if}
    </div>
    {#if expanded.includes(b.id)}
      <div class="bm-more">
        {#if b.note}<div class="bm-note">{b.note}</div>{:else}<div class="bm-note faint">No note.</div>{/if}
        {#if b.tags.length}
          <div class="bm-tags">
            {#each b.tags as t (t)}<span class="tag-chip small">{t}</span>{/each}
          </div>
        {/if}
        <div class="bm-actions">
          <button type="button" class="btn-ghost btn-small" onclick={() => onEdit(b)}>Edit</button>
          <button type="button" class="btn-ghost btn-small" onclick={() => onDelete(b)}>Delete</button>
        </div>
      </div>
    {/if}
  </li>
{/snippet}

<div class="bookmarks-panel">
  <label class="bm-tree-label">
    <input
      type="checkbox"
      class="bm-tree-toggle"
      checked={treeView}
      onchange={(e) => setTreeView(e.currentTarget.checked)}
    />
    Tree view by tag
  </label>

  <section class="bm-section">
    <h3>Continue reading</h3>
    {#if recent.length === 0}
      <div class="muted bm-empty">Documents you are partway through show up here.</div>
    {:else}
      <ul class="bm-list">
        {#each recent as p (`${p.root_id}:${p.rel}`)}
          <li>
            <button
              type="button"
              class="bm-row recent"
              class:current={openKey === `${p.root_id}:${p.rel}`}
              title={`${windowsFullPath(p.doc?.root_path || '', p.rel)}\n${Math.round((p.progress || 0) * 100)}% read`}
              onclick={() => onOpenRecent(p)}
            >
              <span class="bm-label">{baseName(p.rel)}</span>
              <span class="bm-progress" aria-label="Read so far">{Math.round((p.progress || 0) * 100)}%</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="bm-section">
    <h3>Bookmarks</h3>
    {#if tags.length}
      <div class="tag-filter" role="group" aria-label="Filter by tag">
        {#each tags as tag (tag)}
          <button
            type="button"
            class="tag-chip"
            class:on={selectedTags.includes(tag)}
            aria-pressed={selectedTags.includes(tag)}
            onclick={() => onToggleTag(tag)}
          >{tag}</button>
        {/each}
      </div>
    {/if}
    {#if bookmarks.length === 0}
      <div class="muted bm-empty">
        No bookmarks yet. Press Ctrl+D in a document, or select text and choose “Bookmark this”.
      </div>
    {:else if visibleCount === 0}
      <div class="muted bm-empty">No bookmarks have all the selected tags.</div>
    {/if}

    {#if treeView}
      {#each folders as f (f.key)}
        {@const open = openFolders.includes(f.key)}
        <div class="bm-folder" class:untagged={f.untagged}>
          <button
            type="button"
            class="bm-folder-head"
            aria-expanded={open}
            onclick={() => toggleFolder(f.key)}
          >
            <span class="bm-folder-caret" class:open aria-hidden="true">›</span>
            <span class="bm-folder-name">{f.label}</span>
            <span class="bm-folder-count">{f.items.length}</span>
          </button>
          {#if open}
            <ul class="bm-list">
              {#each f.items as b (b.id)}
                {@render bookmarkRow(b)}
              {/each}
            </ul>
          {/if}
        </div>
      {/each}
    {:else}
      {#each groups as g (g.key)}
        <div class="bm-group">
          <div class="bm-doc" title={windowsRelPath(g.rel)}>
            <span>{baseName(g.rel)}</span>
            {#if g.missing}<span class="bm-badge missing">Missing</span>{/if}
          </div>
          <ul class="bm-list">
            {#each g.items as b (b.id)}
              {@render bookmarkRow(b)}
            {/each}
          </ul>
        </div>
      {/each}
    {/if}
  </section>
</div>
