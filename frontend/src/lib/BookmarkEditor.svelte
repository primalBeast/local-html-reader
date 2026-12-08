<script lang="ts">
  import { onMount } from 'svelte';
  import { parseTags } from './bookmarksApi';

  let {
    title,
    quote = '',
    label: initialLabel = '',
    note: initialNote = '',
    tags: initialTags = [],
    suggestions = [],
    canDelete = false,
    error = null,
    onSave,
    onDelete,
    onCancel,
  }: {
    title: string;
    quote?: string;
    label?: string;
    note?: string;
    tags?: string[];
    suggestions?: string[];
    canDelete?: boolean;
    error?: string | null;
    onSave: (value: { label: string; note: string; tags: string[] }) => void | Promise<void>;
    onDelete?: () => void | Promise<void>;
    onCancel: () => void;
  } = $props();

  // The editor is created fresh each time it opens, so the starting values are read once.
  // svelte-ignore state_referenced_locally
  let label = $state(initialLabel);
  // svelte-ignore state_referenced_locally
  let note = $state(initialNote);
  // svelte-ignore state_referenced_locally
  let tags = $state<string[]>([...initialTags]);
  let tagDraft = $state('');
  let saving = $state(false);
  let labelEl = $state<HTMLInputElement | null>(null);

  const unused = $derived(
    suggestions.filter((s) => !tags.some((t) => t.toLowerCase() === s.toLowerCase())),
  );

  function commitDraft() {
    if (!tagDraft.trim()) return;
    tags = parseTags(tagDraft, tags);
    tagDraft = '';
  }

  function onTagKey(e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ',') {
      if (tagDraft.trim()) {
        e.preventDefault();
        commitDraft();
      }
    } else if (e.key === 'Backspace' && !tagDraft && tags.length) {
      tags = tags.slice(0, -1);
    }
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    commitDraft();
    saving = true;
    try {
      await onSave({ label: label.trim(), note: note.trim(), tags });
    } finally {
      saving = false;
    }
  }

  onMount(() => {
    queueMicrotask(() => labelEl?.focus());
  });
</script>

<div
  class="modal-backdrop"
  role="presentation"
  onclick={(e) => {
    if (e.currentTarget === e.target) onCancel();
  }}
  onkeydown={(e) => {
    if (e.key === 'Escape') onCancel();
  }}
>
  <div class="modal bookmark-editor" role="dialog" aria-labelledby="bookmark-editor-title">
    <form onsubmit={save}>
      <h2 id="bookmark-editor-title">{title}</h2>
      {#if quote}
        <blockquote class="bookmark-quote">{quote.length > 280 ? `${quote.slice(0, 280)}…` : quote}</blockquote>
      {/if}
      <label class="bookmark-field">
        <span>Label</span>
        <input type="text" bind:value={label} bind:this={labelEl} maxlength="200" placeholder="Name this bookmark" />
      </label>
      <label class="bookmark-field">
        <span>Note</span>
        <textarea bind:value={note} rows="3" maxlength="10000" placeholder="Optional note"></textarea>
      </label>
      <div class="bookmark-field">
        <span>Tags</span>
        <div class="tag-input">
          {#each tags as tag (tag)}
            <span class="tag-chip on">
              {tag}
              <button type="button" aria-label={`Remove tag ${tag}`} onclick={() => (tags = tags.filter((t) => t !== tag))}>×</button>
            </span>
          {/each}
          <input
            type="text"
            bind:value={tagDraft}
            onkeydown={onTagKey}
            onblur={commitDraft}
            placeholder={tags.length ? '' : 'Add tags, comma separated'}
            aria-label="Add tag"
          />
        </div>
        {#if unused.length}
          <div class="tag-suggestions">
            {#each unused.slice(0, 12) as s (s)}
              <button type="button" class="tag-chip" onclick={() => (tags = parseTags(s, tags))}>+ {s}</button>
            {/each}
          </div>
        {/if}
      </div>
      {#if error}
        <div class="error">{error}</div>
      {/if}
      <div class="modal-actions">
        {#if canDelete && onDelete}
          <button class="btn-ghost danger" type="button" onclick={() => void onDelete?.()}>Delete</button>
        {/if}
        <button class="btn-ghost" type="button" onclick={onCancel}>Cancel</button>
        <button class="btn" type="submit" disabled={saving}>Save</button>
      </div>
    </form>
  </div>
</div>
