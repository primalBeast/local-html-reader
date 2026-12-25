/** Debounce while a folder path is typed. Blur, Enter, and Browse check immediately. */
export const FOLDER_CHECK_DELAY_MS = 250;

export type FolderVerdict = {
  valid: boolean;
  exists: boolean;
  is_dir: boolean;
  resolved?: string;
  reason?: string;
};

export type FolderBrowseResult = {
  cancelled: boolean;
  path: string;
  reason?: string;
};

export type FolderPhase = 'empty' | 'checking' | 'valid' | 'invalid';

export type FolderSnapshot = {
  phase: FolderPhase;
  message: string;
  blocked: boolean;
  value: string;
};

export function folderBlocked(value: string, required: boolean, phase: FolderPhase): boolean {
  if (!value.trim()) return required;
  return phase !== 'valid';
}

export function applyVerdict(verdict: FolderVerdict): { phase: FolderPhase; message: string } {
  if (!verdict.valid && verdict.reason === 'empty') {
    return { phase: 'empty', message: '' };
  }
  if (verdict.valid && verdict.is_dir) {
    return { phase: 'valid', message: 'Folder found' };
  }
  return { phase: 'invalid', message: verdict.reason || 'Folder not found' };
}

function isAbort(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError');
}

export type FolderFieldController = {
  setValue: (next: string, delayMs?: number) => Promise<void>;
  checkNow: () => Promise<void>;
  snapshot: () => FolderSnapshot;
  dispose: () => void;
};

/**
 * One folder field. A newer check cancels the previous request and ignores
 * its result, so a slow response cannot replace a newer path.
 */
export function createFolderField(options: {
  required?: () => boolean;
  validate: (path: string, signal: AbortSignal) => Promise<FolderVerdict>;
  delayMs?: number;
  onChange?: (snapshot: FolderSnapshot) => void;
  schedule?: (fn: () => void, ms: number) => () => void;
}): FolderFieldController {
  const delayMs = options.delayMs ?? FOLDER_CHECK_DELAY_MS;
  const schedule = options.schedule ?? ((fn, ms) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  });

  let value = '';
  let phase: FolderPhase = 'empty';
  let message = '';
  let seq = 0;
  let abort: AbortController | null = null;
  let cancelTimer: (() => void) | null = null;

  function snapshot(): FolderSnapshot {
    const shown = value.trim() ? phase : 'empty';
    const shownMessage = shown === 'empty' ? '' : message;
    return {
      phase: shown,
      message: shownMessage,
      blocked: folderBlocked(value, Boolean(options.required?.()), shown),
      value,
    };
  }

  function emit(): void {
    options.onChange?.(snapshot());
  }

  function stopTimer(): void {
    cancelTimer?.();
    cancelTimer = null;
  }

  function begin(path: string, delay: number): Promise<void> {
    stopTimer();
    const my = ++seq;
    abort?.abort();
    const controller = new AbortController();
    abort = controller;
    phase = 'checking';
    message = '';
    emit();

    let finish: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finish = () => resolve();
    });

    const run = () => {
      cancelTimer = null;
      void options.validate(path, controller.signal).then(
        (verdict) => {
          if (my !== seq) return finish();
          const next = applyVerdict(verdict);
          phase = next.phase;
          message = next.message;
          emit();
          finish();
        },
        (err: unknown) => {
          if (my !== seq || isAbort(err)) return finish();
          phase = 'invalid';
          message = 'Could not check folder';
          emit();
          finish();
        },
      );
    };

    if (delay <= 0) run();
    else {
      const cancel = schedule(() => {
        cancelTimer = null;
        run();
      }, delay);
      cancelTimer = () => {
        cancel();
        finish();
      };
    }
    return done;
  }

  function setValue(next: string, delay = delayMs): Promise<void> {
    value = next;
    if (!next.trim()) {
      stopTimer();
      seq += 1;
      abort?.abort();
      abort = null;
      phase = 'empty';
      message = '';
      emit();
      return Promise.resolve();
    }
    return begin(next.trim(), delay);
  }

  function checkNow(): Promise<void> {
    return setValue(value, 0);
  }

  function dispose(): void {
    stopTimer();
    seq += 1;
    abort?.abort();
    abort = null;
  }

  return { setValue, checkNow, snapshot, dispose };
}
