<script lang="ts">
  import {
    LIST_MARKER_COLOR,
    MARKER_TICK_PX,
    PAGE_MARKER_COLOR,
    binFractions,
    markerLanes,
    type MarkerLane,
  } from './searchMarkers';

  let {
    list = [],
    page = [],
  }: {
    list?: number[];
    page?: number[];
  } = $props();

  let track = $state<HTMLDivElement | null>(null);
  let canvas = $state<HTMLCanvasElement | null>(null);

  function paint() {
    const el = track;
    const surface = canvas;
    if (!el || !surface) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    if (width <= 0 || height <= 0) {
      surface.width = 0;
      surface.height = 0;
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const pxW = Math.max(1, Math.round(width * dpr));
    const pxH = Math.max(1, Math.round(height * dpr));
    if (surface.width !== pxW) surface.width = pxW;
    if (surface.height !== pxH) surface.height = pxH;
    const ctx = surface.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const lanes = markerLanes(list.length > 0, page.length > 0);
    const draw = (fractions: number[], lane: MarkerLane | null, color: string) => {
      if (!lane || fractions.length === 0) return;
      const binned = binFractions(fractions, height);
      ctx.fillStyle = color;
      const x = lane.x * width;
      const w = Math.max(1, lane.width * width);
      const tick = MARKER_TICK_PX;
      for (const fraction of binned) {
        const y = Math.min(Math.max(0, height - tick), Math.max(0, fraction * height - tick / 2));
        ctx.fillRect(x, y, w, tick);
      }
    };
    draw(list, lanes.list, LIST_MARKER_COLOR);
    draw(page, lanes.page, PAGE_MARKER_COLOR);
  }

  $effect(() => {
    void list;
    void page;
    void track;
    void canvas;
    paint();
  });

  $effect(() => {
    const el = track;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => paint());
    observer.observe(el);
    return () => observer.disconnect();
  });
</script>

<div class="search-markers" bind:this={track} aria-hidden="true">
  <canvas bind:this={canvas}></canvas>
</div>
