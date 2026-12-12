<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { api, nodeToHit, type DocumentHit, type TreeNode } from './api';
  import Tree from './Tree.svelte';
  import {
    FILES_PER_PAGE,
    HitSession,
    ROW_HEIGHT,
    clampPeekHeight,
    EXPAND_ALL_CONCURRENCY,
    collectHits,
    collapseAllState,
    displayHitText,
    expandAllState,
    expandedAfterQuery,
    fileFromNode,
    fileHasMore,
    fileKey,
    filesInTree,
    filesToExpand,
    formatHitCount,
    groupAllHits,
    hitActivation,
    hitAfter,
    hitKeyAction,
    hitRowTitle,
    hitViewStatus,
    hitsFillPanel,
    isAbortError,
    isHitFocusTarget,
    linkAbortSignals,
    mergeHitPage,
    nextFileCount,
    normalizeContext,
    oneLine,
    queryKey,
    queryTransition,
    searchKey,
    rowBefore,
    rowBeforeChars,
    paragraphParts,
    rowIndexForHit,
    runTaskPool,
    showMoreFor,
    stepHit,
    virtualSlice,
    type ContextLength,
    type FileHitState,
    type FileRef,
    type FlatRow,
    type HitQuery,
    type HitSnippet,
    type NavThen,
    type PeekSettings,
    type ShowMore,
  } from './searchHits';

  let {
    nodes,
    selected = null,
    openingKey = null,
    query,
    regex,
    matchCase,
    wholeWord,
    context,
    allHits,
    peekHeight = 160,
    peekCollapsed = false,
    onPeek,
    onPeekDrag,
    loading = false,
    noRoots = false,
    searching = false,
    onContext,
    onAllHits,
    onOpen,
    onOpenHit,
    onPathMenu,
    focusSearch,
  }: {
    nodes: TreeNode[];
    selected?: DocumentHit | null;
    openingKey?: string | null;
    query: string;
    regex: boolean;
    matchCase: boolean;
    wholeWord: boolean;
    context: ContextLength;
    allHits: boolean;
    peekHeight?: number;
    peekCollapsed?: boolean;
    onPeek?: (peek: PeekSettings, immediate: boolean) => void;
    onPeekDrag?: (active: boolean) => void;
    loading?: boolean;
    noRoots?: boolean;
    searching?: boolean;
    onContext: (value: ContextLength) => void;
    onAllHits: (value: boolean) => void;
    onOpen: (doc: DocumentHit) => void;
    onOpenHit: (file: FileRef, hit: HitSnippet) => void;
    onPathMenu?: (event: MouseEvent, node: TreeNode) => void;
    focusSearch: () => void;
  } = $props();

  const session = new HitSession();
  const view = new Map<string, FileHitState>();
  const readyCache = new Map<string, FileHitState>();
  const pendingLoads = new Map<string, Promise<void>>();

  let viewRev = $state(0);
  let loadedThrough = $state(0);
  let expanded = $state<Record<string, boolean>>({});
  let selectedHit = $state<{ file: FileRef; hit: HitSnippet } | null>(null);
  let scroller = $state<HTMLDivElement | null>(null);
  let scrollTop = $state(0);
  let viewport = $state(480);
  let paneWidth = $state(0);
  let seenRowWidth = $state(0);
  /** Query the panel last applied. Context-only changes do not clear `expanded`. */
  let appliedQuery: HitQuery | null = null;
  let appliedAll = false;
  let peekDragging = $state(false);
  let paragraphText = $state<{ before: string; match: string; after: string } | null>(null);
  let paragraphLoading = $state(false);
  let paragraphError = $state(false);
  let paraAbort: AbortController | null = null;
  let paraGen = 0;
  let expandRun: AbortController | null = null;

  type PendingCursor = { fileKey: string; then: NavThen; afterIndex?: number; focusRow: boolean };
  let pendingCursor: PendingCursor | null = null;

  let flatRows = $derived.by(() => {
    void viewRev;
    if (!allHits || !query.trim()) return [] as FlatRow[];
    return groupAllHits(filesInTree(nodes).slice(0, loadedThrough), view);
  });
  let windowed = $derived(virtualSlice(flatRows.length, scrollTop, viewport, ROW_HEIGHT));
  let visibleRows = $derived(flatRows.slice(windowed.start, windowed.end));
  let bottomPad = $derived(Math.max(0, windowed.height - windowed.offset - visibleRows.length * ROW_HEIGHT));
  let showAll = $derived(Boolean(query.trim()) && allHits);
  let beforeChars = $derived(rowBeforeChars(context));

  function activeQuery(): HitQuery {
    return { q: query.trim(), regex, matchCase, wholeWord, context };
  }

  function bump() {
    viewRev += 1;
  }

  function publish(key: string, state: FileHitState) {
    view.set(key, state);
    bump();
  }

  function cancelExpandQueue() {
    expandRun?.abort();
    expandRun = null;
  }

  /** Fetch hit lists a few files at a time. Collapse all or a new query aborts `run`. */
  function queueHitLoads(files: FileRef[]) {
    cancelExpandQueue();
    if (!files.length) return;
    const run = new AbortController();
    expandRun = run;
    void runTaskPool(files, (file, _index, signal) => loadFileHits(file, signal), {
      concurrency: EXPAND_ALL_CONCURRENCY,
      signal: run.signal,
    })
      .catch(() => undefined)
      .finally(() => {
        if (expandRun === run) expandRun = null;
      });
  }

  async function loadFileHits(file: FileRef, extra?: AbortSignal): Promise<void> {
    const captured = activeQuery();
    if (!captured.q || extra?.aborted) return;
    const generation = session.generation;
    const linked = extra ? linkAbortSignals([session.signal, extra]) : null;
    const signal = linked ? linked.signal : session.signal;
    if (signal.aborted) {
      linked?.unlink();
      return;
    }
    const sig = session.key;
    if (queryKey(captured) !== sig) {
      linked?.unlink();
      return;
    }
    const key = fileKey(file);
    const cacheKey = `${sig}|${key}`;
    const cached = readyCache.get(cacheKey);
    if (cached) {
      if (view.get(key) !== cached) publish(key, cached);
      linked?.unlink();
      return;
    }
    const existing = pendingLoads.get(cacheKey);
    if (existing) {
      linked?.unlink();
      return existing;
    }
    if (hitViewStatus(view.get(key)) === 'idle') publish(key, { status: 'loading' });
    const job = (async () => {
      try {
        await collectHits(
          (offset, limit) =>
            api.hits(file.root_id, file.rel, captured.q, {
              flags: { regex: captured.regex, matchCase: captured.matchCase, wholeWord: captured.wholeWord },
              context: captured.context,
              offset,
              limit,
              signal,
            }),
          (hits, total, capped) => {
            if (signal.aborted || !session.current(generation)) return;
            const state: FileHitState = {
              status: 'ready',
              total,
              hits,
              capped,
              exhausted: hits.length >= total,
            };
            view.set(key, state);
            if (hitsFillPanel(state)) readyCache.set(cacheKey, state);
            bump();
          },
          signal,
        );
      } catch (err) {
        if (isAbortError(err) || signal.aborted || !session.current(generation)) return;
        if (hitViewStatus(view.get(key)) === 'loading' || hitViewStatus(view.get(key)) === 'idle') {
          publish(key, { status: 'error' });
        }
      }
    })();
    pendingLoads.set(cacheKey, job);
    const forget = () => {
      if (pendingLoads.get(cacheKey) === job) pendingLoads.delete(cacheKey);
    };
    signal.addEventListener('abort', forget, { once: true });
    try {
      await job;
    } finally {
      signal.removeEventListener('abort', forget);
      linked?.unlink();
      if (pendingLoads.get(cacheKey) === job) pendingLoads.delete(cacheKey);
    }
  }

  function loadThrough(list: FileRef[], through: number) {
    const target = Math.min(list.length, Math.max(0, through));
    for (let i = 0; i < target; i += 1) void loadFileHits(list[i]);
    if (target !== loadedThrough) loadedThrough = target;
    bump();
  }

  let autoPages = 0;

  $effect(() => {
    const next = activeQuery();
    const sig = queryKey(next);
    const useAll = allHits && Boolean(next.q);
    const list = filesInTree(nodes);
    void sig;
    void useAll;
    void list;
    untrack(() => {
      const prev = appliedQuery;
      const kind = queryTransition(prev, next);
      const begun = session.begin(next);
      const allChanged = appliedAll !== allHits;
      if (begun.changed) {
        cancelExpandQueue();
        view.clear();
        pendingLoads.clear();
        loadedThrough = 0;
        pendingCursor = null;
        autoPages = 0;
        seenRowWidth = 0;
        expanded = expandedAfterQuery(expanded, prev, next);
        if (kind === 'search') {
          // A new search starts every file from its first 200 hits again.
          readyCache.clear();
          selectedHit = null;
          paragraphText = null;
          paraAbort?.abort();
        }
        bump();
      }
      appliedQuery = { ...next };
      appliedAll = allHits;
      if (!next.q) return;
      if (useAll) {
        let through = loadedThrough;
        const first = Math.min(FILES_PER_PAGE, list.length);
        if (through < first) through = first;
        through = Math.min(list.length, through);
        loadThrough(list, through);
      } else if (begun.changed) {
        queueHitLoads(list.filter((file) => expanded[fileKey(file)]));
      } else if (allChanged) {
        const needs = list.filter((file) => expanded[fileKey(file)] && hitViewStatus(view.get(fileKey(file))) === 'idle');
        if (needs.length) queueHitLoads(needs);
      }
    });
  });

  $effect(() => {
    const rows = flatRows.length;
    const el = scroller;
    const useAll = showAll;
    // Re-run after the scroller is measured, so a short first page still fills the viewport.
    void viewport;
    if (!useAll || rows === 0 || !el) return;
    queueMicrotask(() => {
      if (autoPages >= 4) return;
      if (el.clientHeight === 0 || el.scrollHeight < ROW_HEIGHT) return;
      if (el.scrollHeight > el.clientHeight + ROW_HEIGHT) return;
      const list = filesInTree(nodes);
      if (loadedThrough >= list.length || loadedThrough === 0) return;
      autoPages += 1;
      loadThrough(list, nextFileCount(loadedThrough, list.length));
    });
  });

  $effect(() => {
    void viewRev;
    void visibleRows.length;
    void showAll;
    queueMicrotask(noteRowWidth);
  });

  $effect(() => {
    const el = scroller;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      scrollTop = el.scrollTop;
      viewport = el.clientHeight || viewport;
      const style = getComputedStyle(el);
      const pad = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
      const next = Math.max(0, Math.round(el.clientWidth - pad));
      if (next > 0 && next !== paneWidth) paneWidth = next;
      noteRowWidth();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  });

  $effect(() => {
    const hit = selectedHit;
    // Context length does not change the paragraph, so a Context: change must not reload the peek.
    const ident = searchKey({ q: query.trim(), regex, matchCase, wholeWord, context: 'medium' });
    void ident;
    const captured = untrack(() => activeQuery());
    paraAbort?.abort();
    const ac = new AbortController();
    paraAbort = ac;
    if (!hit || !captured.q) {
      paragraphText = null;
      paragraphLoading = false;
      paragraphError = false;
      return;
    }
    paragraphLoading = true;
    paragraphError = false;
    paragraphText = null;
    const gen = ++paraGen;
    void api
      .hitParagraph(hit.file.root_id, hit.file.rel, hit.hit.index, captured.q, {
        flags: { regex: captured.regex, matchCase: captured.matchCase, wholeWord: captured.wholeWord },
        signal: ac.signal,
      })
      .then((body) => {
        if (ac.signal.aborted || gen !== paraGen) return;
        paragraphText = paragraphParts(body);
        paragraphLoading = false;
      })
      .catch((err) => {
        if (isAbortError(err) || ac.signal.aborted || gen !== paraGen) return;
        paragraphText = null;
        paragraphError = true;
        paragraphLoading = false;
      });
    return () => ac.abort();
  });

  onDestroy(() => {
    cancelExpandQueue();
    session.cancel();
    paraAbort?.abort();
  });

  function noteRowWidth() {
    const root = scroller;
    if (!root || !showAll) return;
    let max = seenRowWidth;
    for (const row of root.querySelectorAll<HTMLElement>('.hit-row')) {
      if (row.scrollWidth > max) max = row.scrollWidth;
    }
    if (max > seenRowWidth) seenRowWidth = max;
  }

  function onResultsScroll() {
    if (!scroller) return;
    scrollTop = scroller.scrollTop;
    viewport = scroller.clientHeight || viewport;
    if (!showAll) return;
    const el = scroller;
    const near = el.scrollTop + el.clientHeight >= el.scrollHeight - ROW_HEIGHT * 6;
    if (!near) return;
    const list = filesInTree(nodes);
    if (loadedThrough >= list.length) return;
    loadThrough(list, nextFileCount(loadedThrough, list.length));
  }

  function toggleHits(node: TreeNode) {
    const key = fileKey(node);
    const open = !expanded[key];
    expanded = { ...expanded, [key]: open };
    if (open) void loadFileHits(fileFromNode(node));
  }

  function expandAll() {
    if (allHits || !query.trim()) return;
    const files = filesToExpand(nodes);
    if (!files.length) return;
    expanded = expandAllState(expanded, files);
    queueHitLoads(files);
  }

  function collapseAll() {
    cancelExpandQueue();
    expanded = collapseAllState();
  }

  function selectedHitKey(): string | null {
    if (!selectedHit) return null;
    return `${fileKey(selectedHit.file)}:${selectedHit.hit.index}`;
  }

  function hitsOf(node: TreeNode): HitSnippet[] {
    void viewRev;
    const state = view.get(fileKey(node));
    return state?.status === 'ready' ? state.hits : [];
  }

  function moreInfoOf(node: TreeNode): (ShowMore & { loading: boolean }) | null {
    void viewRev;
    const state = view.get(fileKey(node));
    if (!state || state.status !== 'ready' || !hitsFillPanel(state)) return null;
    const more = showMoreFor(state);
    if (!more) return null;
    return { ...more, loading: more.action === 'more' && state.loadingMore === true };
  }

  function statusOf(node: TreeNode) {
    void viewRev;
    return hitViewStatus(view.get(fileKey(node)));
  }

  function focusSelectedRow(takeFocus: boolean) {
    const hit = selectedHit;
    const root = scroller;
    if (!hit || !root) return;
    const key = `${fileKey(hit.file)}:${hit.hit.index}`;
    const sel = `[data-hit-key="${CSS.escape(key)}"]`;
    const go = () => {
      const row = root.querySelector<HTMLElement>(sel);
      if (!row) return;
      if (takeFocus) row.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    };
    if (showAll) {
      const idx = rowIndexForHit(flatRows, fileKey(hit.file), hit.hit.index);
      if (idx >= 0) {
        const top = idx * ROW_HEIGHT;
        const bottom = top + ROW_HEIGHT;
        if (top < root.scrollTop) root.scrollTop = top;
        else if (bottom > root.scrollTop + root.clientHeight) root.scrollTop = bottom - root.clientHeight;
      }
    }
    requestAnimationFrame(go);
  }

  function choose(file: FileRef, hit: HitSnippet, focusRow: boolean) {
    selectedHit = { file, hit };
    if (!showAll) {
      const key = fileKey(file);
      if (!expanded[key]) expanded = { ...expanded, [key]: true };
    }
    queueMicrotask(() => focusSelectedRow(focusRow));
  }

  function settlePending() {
    const want = pendingCursor;
    if (!want) return;
    const state = view.get(want.fileKey);
    if (!state || state.status === 'loading') return;
    if (state.status !== 'ready') {
      pendingCursor = null;
      return;
    }
    if (!hitsFillPanel(state)) return;
    const hit = hitAfter(state.hits, want.afterIndex ?? -1, want.then);
    const list = filesInTree(nodes);
    const file = list.find((item) => fileKey(item) === want.fileKey);
    pendingCursor = null;
    if (hit && file) {
      choose(file, hit, want.focusRow);
      return;
    }
    if (!file) return;
    const last = state.hits.at(-1);
    if (!last) return;
    selectedHit = { file, hit: last };
    moveHit(want.then === 'last' ? -1 : 1, want.focusRow);
  }

  function moveHit(delta: 1 | -1, focusRow: boolean, noteKey: string | null = null) {
    const list = filesInTree(nodes);
    const cursor = noteKey
      ? { fileKey: noteKey, index: -1 }
      : selectedHit
        ? { fileKey: fileKey(selectedHit.file), index: selectedHit.hit.index }
        : null;
    const step = stepHit(
      list,
      cursor,
      delta,
      (item) => {
        const state = view.get(fileKey(item));
        if (!state || state.status !== 'ready') return null;
        return state.hits;
      },
      (item) => {
        const state = view.get(fileKey(item));
        return !!state && state.status === 'ready' && hitsFillPanel(state);
      },
      noteKey != null,
      (item) => {
        const state = view.get(fileKey(item));
        return !!state && state.status === 'ready' && fileHasMore(state);
      },
    );
    if (step.type === 'stay') return;
    if (step.type === 'note') {
      if (!showAll && !expanded[step.fileKey]) expanded = { ...expanded, [step.fileKey]: true };
      focusMore(step.fileKey, focusRow);
      return;
    }
    if (step.type === 'load') {
      pendingCursor = { fileKey: step.fileKey, then: step.then, afterIndex: step.afterIndex, focusRow };
      if (!showAll) expanded = { ...expanded, [step.fileKey]: true };
      else {
        const idx = list.findIndex((item) => fileKey(item) === step.fileKey);
        if (idx >= loadedThrough) loadThrough(list, idx + 1);
      }
      void loadFileHits(step.file).then(() => settlePending());
      return;
    }
    const file = list.find((item) => fileKey(item) === step.cursor.fileKey);
    const state = file ? view.get(step.cursor.fileKey) : undefined;
    const hit = state?.status === 'ready' ? state.hits.find((item) => item.index === step.cursor.index) : undefined;
    if (file && hit) choose(file, hit, focusRow);
  }

  /** The hit row that has keyboard focus (Tab can focus a row without selecting it). */
  function hitFromRow(target: EventTarget | null): { file: FileRef; hit: HitSnippet } | null {
    if (!(target instanceof Element)) return null;
    const key = target.closest<HTMLElement>('.hit-row')?.getAttribute('data-hit-key');
    if (!key) return null;
    for (const file of filesInTree(nodes)) {
      const prefix = `${fileKey(file)}:`;
      if (!key.startsWith(prefix)) continue;
      const state = view.get(fileKey(file));
      if (state?.status !== 'ready') continue;
      const hit = state.hits.find((h) => `${prefix}${h.index}` === key);
      if (hit) return { file, hit };
    }
    return null;
  }

  function noteFile(target: EventTarget | null): { file: FileRef; openLink: boolean } | null {
    if (!(target instanceof Element)) return null;
    const row = target.closest<HTMLElement>('.hits-more');
    const key = row?.getAttribute('data-more-key');
    if (!key) return null;
    const file = filesInTree(nodes).find((item) => fileKey(item) === key);
    if (!file) return null;
    return { file, openLink: Boolean(target.closest('.hits-open-file')) };
  }

  function focusMore(key: string, takeFocus: boolean) {
    const root = scroller;
    if (!root) return;
    if (showAll) {
      const idx = flatRows.findIndex((row) => row.kind === 'more' && row.action === 'more' && fileKey(row.file) === key);
      if (idx >= 0) {
        const top = idx * ROW_HEIGHT;
        const bottom = top + ROW_HEIGHT;
        if (top < root.scrollTop) root.scrollTop = top;
        else if (bottom > root.scrollTop + root.clientHeight) {
          root.scrollTop = Math.max(0, bottom - root.clientHeight);
        }
        scrollTop = root.scrollTop;
      }
    }
    const go = () => {
      let row: HTMLElement | null = null;
      for (const item of root.querySelectorAll<HTMLElement>('.hits-more')) {
        if (item.getAttribute('data-more-key') !== key) continue;
        row = item.querySelector<HTMLElement>('.hits-show-more');
        break;
      }
      if (!row) return;
      if (takeFocus) row.focus({ preventScroll: true });
      if (showAll) return;
      const rootRect = root.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      if (rect.top < rootRect.top) root.scrollTop += rect.top - rootRect.top;
      else if (rect.bottom > rootRect.bottom) root.scrollTop += rect.bottom - rootRect.bottom;
    };
    requestAnimationFrame(() => requestAnimationFrame(go));
  }

  async function loadMoreFileHits(file: FileRef): Promise<void> {
    const captured = activeQuery();
    if (!captured.q) return;
    const key = fileKey(file);
    const current = view.get(key);
    if (!current || current.status !== 'ready' || current.loadingMore) return;
    const more = showMoreFor(current);
    if (!more || more.action !== 'more') return;
    const generation = session.generation;
    const signal = session.signal;
    if (signal.aborted || !session.current(generation)) return;
    const cacheKey = `${session.key}|${key}`;
    publish(key, { ...current, loadingMore: true });
    const active = document.activeElement;
    const keepFocus =
      active instanceof Element && active.closest('.hits-more')?.getAttribute('data-more-key') === key;
    try {
      const page = await api.hits(file.root_id, file.rel, captured.q, {
        flags: { regex: captured.regex, matchCase: captured.matchCase, wholeWord: captured.wholeWord },
        context: captured.context,
        offset: more.offset,
        limit: more.limit,
        signal,
      });
      if (signal.aborted || !session.current(generation)) return;
      const latest = view.get(key);
      const base = latest && latest.status === 'ready' ? latest : current;
      const merged = mergeHitPage(base, page);
      const next: FileHitState = { status: 'ready', ...merged, loadingMore: false };
      view.set(key, next);
      readyCache.set(cacheKey, next);
      bump();
      if (showMoreFor(next)?.action === 'more') {
        if (keepFocus) focusMore(key, true);
      } else if (keepFocus) {
        const last = merged.hits.at(-1);
        if (last) choose(file, last, true);
      }
    } catch (err) {
      if (isAbortError(err) || signal.aborted || !session.current(generation)) return;
      const latest = view.get(key);
      if (latest && latest.status === 'ready') publish(key, { ...latest, loadingMore: false });
    }
  }

  function openFilePlain(file: FileRef) {
    onOpen({
      root_id: file.root_id,
      root_path: file.root_path,
      rel: file.rel,
      name: file.name,
      size: file.size ?? 0,
      mtime: file.mtime ?? 0,
    });
  }

  function onHitKeydown(event: KeyboardEvent) {
    if (!isHitFocusTarget(event.target)) return;
    const action = hitKeyAction(event.key);
    if (action === 'ignore') return;
    const note = noteFile(event.target);
    const activation = hitActivation(action, note != null, note?.openLink === true);
    event.preventDefault();
    event.stopPropagation();
    if (activation === 'escape') {
      focusSearch();
      return;
    }
    if (activation === 'show-more') {
      if (note) void loadMoreFileHits(note.file);
      return;
    }
    if (activation === 'open-file') {
      if (note) openFilePlain(note.file);
      return;
    }
    if (activation === 'open-hit') {
      const focused = hitFromRow(event.target);
      if (focused) {
        selectedHit = focused;
        onOpenHit(focused.file, focused.hit);
      } else if (selectedHit) onOpenHit(selectedHit.file, selectedHit.hit);
      return;
    }
    const fromPeek = event.target instanceof Element && Boolean(event.target.closest('.peek-body'));
    if (note) {
      moveHit(activation === 'move-next' ? 1 : -1, !fromPeek, fileKey(note.file));
      return;
    }
    const focused = hitFromRow(event.target);
    if (focused) selectedHit = focused;
    moveHit(activation === 'move-next' ? 1 : -1, !fromPeek);
  }

  function openHit(file: FileRef, hit: HitSnippet) {
    selectedHit = { file, hit };
    onOpenHit(file, hit);
  }

  function publishPeek(height: number, collapsed: boolean, immediate: boolean) {
    onPeek?.({ search_peek_height: clampPeekHeight(height), search_peek_collapsed: collapsed }, immediate);
  }

  function onPeekDown(event: PointerEvent) {
    if (peekCollapsed) return;
    event.preventDefault();
    peekDragging = true;
    onPeekDrag?.(true);
    const startY = event.clientY;
    const startH = peekHeight;
    const collapsed = peekCollapsed;
    let latest = startH;
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    const move = (ev: PointerEvent) => {
      latest = clampPeekHeight(startH + (startY - ev.clientY));
      publishPeek(latest, collapsed, false);
    };
    const up = () => {
      publishPeek(latest, collapsed, true);
      peekDragging = false;
      onPeekDrag?.(false);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  }

  function togglePeek() {
    publishPeek(peekHeight, !peekCollapsed, true);
  }

  function hitLabel(file: FileRef): string {
    return file.name || file.rel;
  }

  function countText(file: FileRef): string {
    void viewRev;
    const state = view.get(fileKey(file));
    if (state && state.status === 'ready') return formatHitCount(state.total, state.capped === true);
    if (file.match_count) return formatHitCount(file.match_count, file.capped === true);
    return '';
  }
</script>

<div class="search-results" data-hit-rev={viewRev} style:--results-pane={paneWidth > 0 ? `${paneWidth}px` : '100%'}>
  <div class="search-hit-tools">
    <label>
      Context:
      <select
        class="context-select"
        aria-label="Search context length"
        value={context}
        onchange={(e) => onContext(normalizeContext(e.currentTarget.value))}
      >
        <option value="short">Short</option>
        <option value="medium">Medium</option>
        <option value="long">Long</option>
      </select>
    </label>
    <label class="all-hits-toggle">
      <input
        type="checkbox"
        checked={allHits}
        onchange={(e) => onAllHits(e.currentTarget.checked)}
      />
      All hits
    </label>
    <div class="hits-bulk-actions">
      <button
        class="expand-all-btn"
        type="button"
        title="Expand all"
        aria-label="Expand all"
        aria-disabled={allHits ? 'true' : 'false'}
        disabled={allHits}
        onclick={expandAll}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M4 4.25 8 8 12 4.25M4 8.25 8 12 12 8.25"
          />
        </svg>
      </button>
      <button
        class="collapse-all-btn"
        type="button"
        title="Collapse all"
        aria-label="Collapse all"
        aria-disabled={allHits ? 'true' : 'false'}
        disabled={allHits}
        onclick={collapseAll}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M4 7.75 8 4 12 7.75M4 11.75 8 8 12 11.75"
          />
        </svg>
      </button>
    </div>
  </div>
  <div class="scroll" bind:this={scroller} onscroll={onResultsScroll}>
    {#if loading}
      <div class="empty">Loading…</div>
    {:else if noRoots}
      <div class="empty">
        No folders are enabled. Open the project menu (top left), check a folder, or add one.
        Documents stay on disk; this app only reads them.
      </div>
    {:else if nodes.length === 0}
      <div class="empty">
        {#if searching}
          Searching…
        {:else if query}
          No documents contain that text.
        {:else}
          No supported documents in the enabled folders.
        {/if}
      </div>
    {:else if showAll}
      <div
        class="hit-list all-hits"
        tabindex="0"
        role="listbox"
        aria-label="All search hits"
        onkeydown={onHitKeydown}
        style:min-width={seenRowWidth > 0 ? `max(100%, ${seenRowWidth}px)` : '100%'}
      >
        {#if windowed.offset > 0}
          <div class="all-hits-pad" style:height={`${windowed.offset}px`}></div>
        {/if}
        {#each visibleRows as row (row.key)}
          {#if row.kind === 'head'}
            <div class="hits-file-head" style={`height: ${ROW_HEIGHT}px`} title={row.file.rel}>
              <span class="hits-file-name">{hitLabel(row.file)}</span>
              {#if countText(row.file)}
                <span class="hits-file-count">{countText(row.file)}</span>
              {/if}
            </div>
          {:else if row.kind === 'loading'}
            <div class="hits-loading" style={`height: ${ROW_HEIGHT}px`} role="status">Loading hits…</div>
          {:else if row.kind === 'error'}
            <div class="hits-error" style={`height: ${ROW_HEIGHT}px`}>Couldn't load hits.</div>
          {:else if row.kind === 'more'}
            <div
              class="hits-more"
              class:is-note={row.action === 'note'}
              class:is-loading={row.loading}
              style={`height: ${ROW_HEIGHT}px`}
              data-more-key={fileKey(row.file)}
            >
              {#if row.action === 'more'}
                <button
                  type="button"
                  class="hits-show-more"
                  aria-busy={row.loading ? 'true' : 'false'}
                  title={row.label}
                  onclick={() => loadMoreFileHits(row.file)}
                >{row.loading ? 'Loading…' : row.label}</button>
              {:else}
                <span class="hits-capped-note">{row.label}</span>
              {/if}
              <button type="button" class="hits-open-file" onclick={() => openFilePlain(row.file)}>Open file</button>
            </div>
          {:else}
            <button
              type="button"
              class="hit-row"
              class:active={selectedHitKey() === `${fileKey(row.file)}:${row.hit.index}`}
              style={`height: ${ROW_HEIGHT}px`}
              data-hit-key={`${fileKey(row.file)}:${row.hit.index}`}
              title={hitRowTitle(row.hit)}
              onclick={() => openHit(row.file, row.hit)}
            >
              <span class="hit-snippet">{rowBefore(row.hit.before, beforeChars)}<span class="hit-match">{oneLine(row.hit.match)}</span>{oneLine(row.hit.after)}</span>
              {#if row.hit.page != null}<span class="hit-page">{row.hit.page}</span>{/if}
            </button>
          {/if}
        {/each}
        {#if bottomPad > 0}
          <div class="all-hits-pad" style:height={`${bottomPad}px`}></div>
        {/if}
      </div>
    {:else}
      <Tree
        {nodes}
        {selected}
        {openingKey}
        {onOpen}
        {onPathMenu}
        hitsActive={Boolean(query.trim())}
        hitEpoch={viewRev}
        isExpandedHits={(node) => Boolean(expanded[fileKey(node)])}
        hitStatus={statusOf}
        hitsFor={hitsOf}
        beforeChars={beforeChars}
        moreInfo={moreInfoOf}
        selectedHitKey={selectedHitKey()}
        onToggleHits={toggleHits}
        onOpenHit={(node, hit) => openHit(fileFromNode(node), hit)}
        onShowMore={(node) => loadMoreFileHits(fileFromNode(node))}
        onOpenFile={(node) => onOpen(nodeToHit(node))}
        onHitKeydown={onHitKeydown}
      />
    {/if}
  </div>
  {#if query.trim()}
    <section class="peek-pane" class:collapsed={peekCollapsed} style:height={peekCollapsed ? undefined : `${peekHeight}px`}>
      <button
        class="peek-resize"
        class:active={peekDragging}
        type="button"
        aria-label="Resize peek"
        onpointerdown={onPeekDown}
      ></button>
      <div class="peek-bar">
        <button
          class="peek-collapse"
          type="button"
          aria-expanded={!peekCollapsed}
          onclick={togglePeek}
        >{peekCollapsed ? '▸' : '▾'} Peek</button>
        {#if selectedHit}
          <span class="peek-title" title={selectedHit.file.rel}>{hitLabel(selectedHit.file)}</span>
          {#if selectedHit.hit.page != null}<span class="hit-page">{selectedHit.hit.page}</span>{/if}
        {/if}
      </div>
      {#if !peekCollapsed}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_static_element_interactions, a11y_no_noninteractive_element_interactions -->
        <div class="peek-body" role="region" aria-label="Hit paragraph" tabindex="0" onkeydown={onHitKeydown}>
          {#if paragraphLoading}
            <div class="hits-loading" role="status">Loading paragraph…</div>
          {:else if paragraphError}
            <span class="muted">Couldn't load this paragraph.</span>
          {:else if paragraphText}
            <p class="peek-paragraph">{displayHitText(paragraphText.before, true)}<span class="hit-match">{displayHitText(paragraphText.match, true)}</span>{displayHitText(paragraphText.after, true)}</p>
          {:else}
            <span class="muted">Select a hit to preview its paragraph.</span>
          {/if}
        </div>
      {/if}
    </section>
  {/if}
</div>
