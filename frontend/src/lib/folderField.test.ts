// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount, type Component } from 'svelte';
import FolderField from './FolderField.svelte';
import { createFolderField, type FolderVerdict } from './folderField';

const validDir: FolderVerdict = {
  valid: true,
  exists: true,
  is_dir: true,
  resolved: 'D:\\Docs\\html',
};

const missingDir: FolderVerdict = {
  valid: false,
  exists: false,
  is_dir: false,
  reason: 'Folder not found',
};

function deferred() {
  let resolve: (verdict: FolderVerdict) => void = () => undefined;
  const promise = new Promise<FolderVerdict>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('folder field checks', () => {
  it('accepts a non-empty folder and leaves submit open', async () => {
    const field = createFolderField({
      required: () => true,
      validate: async () => validDir,
    });
    await field.setValue('D:\\Docs\\html', 0);
    expect(field.snapshot()).toMatchObject({
      phase: 'valid',
      message: 'Folder found',
      blocked: false,
      value: 'D:\\Docs\\html',
    });
    field.dispose();
  });

  it('blocks submit when a non-empty folder is invalid', async () => {
    const field = createFolderField({
      required: () => true,
      validate: async () => missingDir,
    });
    await field.setValue('D:\\missing', 0);
    expect(field.snapshot()).toMatchObject({
      phase: 'invalid',
      message: 'Folder not found',
      blocked: true,
    });
    field.dispose();
  });

  it('allows an empty optional folder and blocks an empty required one, with no message', async () => {
    const optional = createFolderField({
      required: () => false,
      validate: async () => missingDir,
    });
    await optional.setValue('   ', 0);
    expect(optional.snapshot()).toMatchObject({ phase: 'empty', message: '', blocked: false });
    optional.dispose();

    const required = createFolderField({
      required: () => true,
      validate: async () => missingDir,
    });
    await required.setValue('', 0);
    expect(required.snapshot()).toMatchObject({ phase: 'empty', message: '', blocked: true });
    required.dispose();
  });

  it('drops a stale response when a newer path is already being checked', async () => {
    const first = deferred();
    const second = deferred();
    const field = createFolderField({
      validate: (path) => (path === 'A' ? first.promise : second.promise),
    });
    const firstDone = field.setValue('A', 0);
    const secondDone = field.setValue('B', 0);
    first.resolve(validDir);
    await firstDone;
    expect(field.snapshot().phase).toBe('checking');
    expect(field.snapshot().value).toBe('B');
    second.resolve(missingDir);
    await secondDone;
    expect(field.snapshot()).toMatchObject({
      phase: 'invalid',
      message: 'Folder not found',
      blocked: true,
      value: 'B',
    });
    field.dispose();
  });

  it('debounces typing by 250ms and checks immediately on demand', async () => {
    const delays: number[] = [];
    let checks = 0;
    const field = createFolderField({
      validate: async () => {
        checks += 1;
        return validDir;
      },
      schedule: (fn, ms) => {
        delays.push(ms);
        return () => {
          void fn;
        };
      },
    });
    void field.setValue('D:\\Docs', 250);
    expect(delays).toEqual([250]);
    expect(checks).toBe(0);
    expect(field.snapshot().blocked).toBe(true);
    await field.checkNow();
    expect(checks).toBe(1);
    expect(field.snapshot().phase).toBe('valid');
    field.dispose();
  });
});

describe('folder field browse button', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  async function settle() {
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await tick();
  }

  function render(props: Record<string, unknown>) {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(FolderField as unknown as Component, {
      target,
      props: { ariaLabel: 'Root folder path', delayMs: 0, ...props },
    });
    return {
      target,
      async destroy() {
        await unmount(app);
        target.remove();
      },
    };
  }

  it('puts the chosen folder in the text box and validates it', async () => {
    const checked: string[] = [];
    const view = render({
      value: 'D:\\old',
      required: true,
      validate: async (path: string) => {
        checked.push(path);
        return { ...validDir, resolved: path };
      },
      browse: async () => ({ cancelled: false, path: 'D:\\Docs\\html', reason: '' }),
    });
    await settle();
    (view.target.querySelector('button') as HTMLButtonElement).click();
    await settle();
    const input = view.target.querySelector('input') as HTMLInputElement;
    expect(input.value).toBe('D:\\Docs\\html');
    expect(checked).toContain('D:\\Docs\\html');
    expect(view.target.querySelector('.folder-field-msg')?.textContent).toBe('Folder found');
    expect(view.target.querySelector('.folder-field')?.getAttribute('data-blocked')).toBe('false');
    expect(view.target.querySelector('button')?.textContent).toContain('Browse');
    await view.destroy();
  });

  it('shows the invalid reason and blocks submit for a bad non-empty folder', async () => {
    const view = render({
      value: '',
      required: true,
      validate: async () => missingDir,
      browse: async () => ({ cancelled: true, path: '', reason: '' }),
    });
    const input = view.target.querySelector('input') as HTMLInputElement;
    input.value = 'D:\\missing';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(view.target.querySelector('.folder-field-msg')?.textContent).toBe('Folder not found');
    expect(view.target.querySelector('input')?.classList.contains('is-invalid')).toBe(true);
    expect(view.target.querySelector('.folder-field')?.getAttribute('data-blocked')).toBe('true');
    await view.destroy();
  });

  it('shows nothing for an empty optional folder and leaves it submittable', async () => {
    const view = render({
      value: '',
      required: false,
      validate: async () => missingDir,
      browse: async () => ({ cancelled: true, path: '', reason: '' }),
    });
    await settle();
    expect(view.target.querySelector('.folder-field-msg')).toBeNull();
    expect(view.target.querySelector('.folder-field')?.getAttribute('data-phase')).toBe('empty');
    expect(view.target.querySelector('.folder-field')?.getAttribute('data-blocked')).toBe('false');
    await view.destroy();
  });

  it('shows the picker note when browse fails on a path that is already valid', async () => {
    const view = render({
      value: 'D:\\Docs\\html',
      required: true,
      validate: async () => validDir,
      browse: async () => ({ cancelled: true, path: '', reason: 'Folder picker is not available' }),
    });
    await settle();
    (view.target.querySelector('button') as HTMLButtonElement).click();
    await settle();
    const messages = [...view.target.querySelectorAll('.folder-field-msg')].map((node) => node.textContent);
    expect(messages).toContain('Folder found');
    expect(messages).toContain('Folder picker is not available');
    await view.destroy();
  });

  it('shows the picker note when browse throws on a path that is already invalid', async () => {
    const view = render({
      value: 'D:\\missing',
      required: true,
      validate: async () => missingDir,
      browse: async () => {
        throw new Error('no display');
      },
    });
    await settle();
    (view.target.querySelector('button') as HTMLButtonElement).click();
    await settle();
    const messages = [...view.target.querySelectorAll('.folder-field-msg')].map((node) => node.textContent);
    expect(messages).toContain('Folder not found');
    expect(messages).toContain('Folder picker is not available');
    expect(view.target.querySelector('.folder-field')?.getAttribute('data-blocked')).toBe('true');
    await view.destroy();
  });
});
