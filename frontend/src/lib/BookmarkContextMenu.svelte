<script lang="ts">
  import { onMount } from 'svelte';
  import { bindMenuDismiss } from './dismissMenu';

  let {
    x,
    y,
    canCopy,
    canBookmark = true,
    onCopy,
    onBookmark,
    onClose,
  }: {
    x: number;
    y: number;
    canCopy: boolean;
    canBookmark?: boolean;
    onCopy: () => void | Promise<void>;
    onBookmark: () => void;
    onClose: () => void;
  } = $props();

  let el = $state<HTMLDivElement | null>(null);
  let left = $state(0);
  let top = $state(0);

  $effect(() => {
    let nextLeft = x;
    let nextTop = y;
    if (el) {
      const box = el.getBoundingClientRect();
      nextLeft = Math.max(8, Math.min(x, window.innerWidth - box.width - 8));
      nextTop = Math.max(8, Math.min(y, window.innerHeight - box.height - 8));
    }
    left = nextLeft;
    top = nextTop;
  });

  onMount(() => bindMenuDismiss(() => el, onClose));
</script>

<div bind:this={el} class="path-menu" style={`left:${left}px;top:${top}px`} role="menu" aria-label="Document">
  {#if canCopy}
    <button type="button" role="menuitem" onclick={async () => { await onCopy(); onClose(); }}>Copy</button>
  {/if}
  {#if canBookmark}
    <button type="button" role="menuitem" onclick={() => { onBookmark(); onClose(); }}>Bookmark this</button>
  {/if}
</div>
