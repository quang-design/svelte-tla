import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { createCompiler } from '../eval/compile-repo.ts';

type IsolatedResult = { ok: boolean; error?: string; invoked?: number };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isClass(value: unknown): value is new () => unknown {
  return typeof value === 'function' && /^class\s/.test(Function.prototype.toString.call(value));
}

async function executeModule(repo: string, file: string): Promise<IsolatedResult> {
  await ensureDom();
  const svelte = await loadSvelte();
  const { pathToFileURL } = await import('node:url');
  const { join } = await import('node:path');
  const { resolvePackageFile } = await import('../models.ts');
  const client = (await import(
    pathToFileURL(resolvePackageFile('svelte', 'src', 'internal', 'client', 'index.js')).href
  )) as { effect_root: (fn: () => void) => () => void };
  const href = createCompiler(repo).emit(file);
  let invoked = 0;
  try {
    const mod = (await import(href)) as Record<string, unknown>;
    invoked += 1;
    const stop = client.effect_root(() => {
      for (const value of Object.values(mod)) {
        if (isClass(value)) {
          try {
            new value();
            invoked += 1;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (message.includes('state_unsafe_mutation') || message.includes('effect_update_depth_exceeded')) throw error;
          }
          continue;
        }
        if (typeof value !== 'function') continue;
        try {
          const result = (value as () => unknown)();
          invoked += 1;
          if (typeof result === 'function') (result as () => void)();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes('state_unsafe_mutation') || message.includes('effect_update_depth_exceeded')) throw error;
          try {
            (value as (arg: EventTarget) => unknown)(new EventTarget());
            invoked += 1;
          } catch (retry) {
            const retryMessage = retry instanceof Error ? retry.message : String(retry);
            if (retryMessage.includes('state_unsafe_mutation') || retryMessage.includes('effect_update_depth_exceeded')) {
              throw retry;
            }
          }
        }
      }
    });
    svelte.flushSync();
    await svelte.settled();
    await new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        try {
          svelte.flushSync();
          resolve();
        } catch (error) {
          reject(error);
        }
      }, 25);
    });
    stop();
    svelte.flushSync();
    return { ok: true, invoked };
  } catch (error) {
    return { ok: false, error: errorMessage(error), invoked };
  }
}

async function mountComponent(repo: string, file: string): Promise<IsolatedResult> {
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const href = createCompiler(repo).emit(file);
    const mod = (await import(href)) as { default: unknown };
    const instance = mount(mod.default as never, { target, props: {} });
    flushSync();
    await Promise.resolve();
    flushSync();
    unmount(instance);
    flushSync();
    target.remove();
    return { ok: true, invoked: 1 };
  } catch (error) {
    target.remove();
    return { ok: false, error: errorMessage(error) };
  }
}

let finished = false;

function finish(result: IsolatedResult): void {
  if (finished) return;
  finished = true;
  console.log(JSON.stringify(result));
}

process.on('uncaughtException', (error) => {
  finish({ ok: false, error: errorMessage(error) });
});

async function main(): Promise<void> {
  const repo = process.argv[2];
  const file = process.argv[3];
  if (!repo || !file) {
    finish({ ok: false, error: 'usage: mount-isolated <repo> <file>' });
    process.exit(1);
  }
  const result = file.endsWith('.svelte') ? await mountComponent(repo, file) : await executeModule(repo, file);
  await new Promise((resolve) => setTimeout(resolve, 40));
  finish(result);
}

await main();
