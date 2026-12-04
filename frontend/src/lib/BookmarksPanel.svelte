<script lang="ts">
  import { groupBookmarks, type Bookmark, type ReadingPositionRow } from './bookmarksApi';
  import { windowsRelPath } from './api';

  let {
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

  const groups = $derived(groupBookmarks(bookmarks, selectedTags));

  function baseName(rel: string): string {
    const parts = rel.split('/');
    return parts[parts.length - 1] || rel;
  }

  const BADGE: Record<string, string> = {
    approximate: 'Approximate',
    changed: 'Changed',
    missing: 'Missing',
  };
  const BADGE_HELP: Record<string, string> = {
    approximate: 'Found near a heading, not the exact text. Open it and press Confirm if it is right.',
    changed: 'The document changed and the passage was not found. This is a best guess.',
    missing: 'The document is gone. The bookmark is kept until you delete it.',
  };
</script>

<div class="bookmarks-panel">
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
              class="bm-row"
              class:current={openKey === `${p.root_id}:${p.rel}`}
              title={windowsRelPath(p.rel)}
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
    {:else if groups.length === 0}
      <div class="muted bm-empty">No bookmarks have all the selected tags.</div>
    {/if}
    {#each groups as g (g.key)}
      <div class="bm-group">
        <div class="bm-doc" title={windowsRelPath(g.rel)}>
          <span>{baseName(g.rel)}</span>
          {#if g.missing}<span class="bm-badge missing">Missing</span>{/if}
        </div>
        <ul class="bm-list">
          {#each g.items as b (b.id)}
            <li class="bm-item">
              <button type="button" class="bm-row" onclick={() => onOpenBookmark(b)} title={b.anchor.quote || b.label}>
                <span class="bm-kind" aria-hidden="true">{b.kind === 'passage' ? '❝' : '◆'}</span>
                <span class="bm-label">{b.label}</span>
                {#if b.status !== 'exact' && !(g.missing && b.status === 'missing')}
                  <span class={`bm-badge ${b.status}`} title={BADGE_HELP[b.status]}>{BADGE[b.status]}</span>
                {/if}
              </button>
              {#if b.note}<div class="bm-note">{b.note}</div>{/if}
              {#if b.tags.length}
                <div class="bm-tags">
                  {#each b.tags as t (t)}<span class="tag-chip small">{t}</span>{/each}
                </div>
              {/if}
              <div class="bm-actions">
                {#if b.status === 'approximate' || b.status === 'changed'}
                  <button
                    type="button"
                    class="btn-ghost btn-small"
                    title="Open it first. If text is selected it becomes the passage; otherwise the bookmark moves to the place shown now."
                    onclick={() => onConfirm(b)}
                  >Confirm</button>
                {/if}
                <button type="button" class="btn-ghost btn-small" onclick={() => onEdit(b)}>Edit</button>
                <button type="button" class="btn-ghost btn-small" onclick={() => onDelete(b)}>Delete</button>
              </div>
            </li>
          {/each}
        </ul>
      </div>
    {/each}
  </section>
</div>
