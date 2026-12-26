<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { api } from './api';
  import {
    createFolderField,
    type FolderBrowseResult,
    type FolderSnapshot,
    type FolderVerdict,
  } from './folderField';

  let {
    value = $bindable(''),
    blocked = $bindable(false),
    ariaLabel,
    placeholder = 'D:\\Docs\\html',
    required = false,
    delayMs = 250,
    validate = (path: string, signal: AbortSignal) => api.validateFolder(path, signal),
    browse = (initial: string) => api.browseFolder(initial),
  }: {
    value?: string;
    blocked?: boolean;
    ariaLabel: string;
    placeholder?: string;
    required?: boolean;
    delayMs?: number;
    validate?: (path: string, signal: AbortSignal) => Promise<FolderVerdict>;
    browse?: (initial: string) => Promise<FolderBrowseResult>;
  } = $props();

  let snap = $state<FolderSnapshot>({
    phase: 'empty',
    message: '',
    blocked: false,
    value: '',
  });
  let pickerNote = $state('');
  let browsing = $state(false);
  // Last path pushed into the field from this component or already applied.
  let echo = '\u0000';
  const msgId = `folder-field-${Math.random().toString(36).slice(2, 9)}`;
  const noteId = `${msgId}-picker`;
  const describedBy = $derived(
    [snap.message ? msgId : '', pickerNote ? noteId : ''].filter(Boolean).join(' '),
  );

  const field = createFolderField({
    required: () => required,
    validate: (path, signal) => validate(path, signal),
    onChange: (next) => {
      snap = next;
      blocked = next.blocked;
    },
  });

  $effect(() => {
    const next = value;
    const delay = delayMs;
    if (next === echo) return;
    echo = next;
    pickerNote = '';
    void field.setValue(next, delay);
  });

  onDestroy(() => field.dispose());

  function onBlur() {
    if (!value.trim()) return;
    void field.checkNow();
  }

  async function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const form = event.currentTarget instanceof HTMLInputElement ? event.currentTarget.form : null;
    await field.checkNow();
    await tick();
    if (field.snapshot().blocked || !form) return;
    try {
      form.requestSubmit();
    } catch {
      /* The submit button is disabled while the folder is still invalid. */
    }
  }

  async function onBrowse() {
    if (browsing) return;
    browsing = true;
    pickerNote = '';
    try {
      const picked = await browse(value.trim());
      if (picked.path && !picked.cancelled) {
        echo = picked.path;
        value = picked.path;
        await field.setValue(picked.path, 0);
        return;
      }
      if (picked.reason) pickerNote = picked.reason;
    } catch {
      pickerNote = 'Folder picker is not available';
    } finally {
      browsing = false;
    }
  }
</script>

<div class="folder-field" data-phase={snap.phase} data-blocked={snap.blocked ? 'true' : 'false'}>
  <div class="folder-field-row">
    <input
      type="text"
      bind:value
      {placeholder}
      aria-label={ariaLabel}
      aria-invalid={snap.phase === 'invalid'}
      aria-describedby={describedBy || undefined}
      spellcheck="false"
      autocomplete="off"
      class:is-valid={snap.phase === 'valid'}
      class:is-invalid={snap.phase === 'invalid'}
      onblur={onBlur}
      onkeydown={onKeydown}
    />
    <button class="btn-ghost folder-browse" type="button" onclick={() => void onBrowse()} disabled={browsing}>
      Browse…
    </button>
  </div>
  {#if snap.phase === 'invalid' && snap.message}
    <p class="folder-field-msg bad" id={msgId} role="alert">{snap.message}</p>
  {:else if snap.phase === 'valid'}
    <p class="folder-field-msg ok" id={msgId}>{snap.message}</p>
  {:else if snap.phase === 'checking'}
    <p class="folder-field-msg" id={msgId}>Checking…</p>
  {/if}
  {#if pickerNote}
    <p class="folder-field-msg" id={noteId}>{pickerNote}</p>
  {/if}
</div>
