<script lang="ts">
  let { open = false }: { open?: boolean } = $props();
</script>

<svg
  class="twist-icon"
  class:open
  viewBox="0 0 16 16"
  width="16"
  height="16"
  aria-hidden="true"
  focusable="false"
>
  <path
    d="M6 3.25 L11 8 L6 12.75"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>

<style>
  .twist-icon {
    display: block;
    width: 16px;
    height: 16px;
    flex: none;
    transition: transform 0.12s ease;
  }

  .twist-icon.open {
    transform: rotate(90deg);
  }
</style>
