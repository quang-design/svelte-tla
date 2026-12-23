import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { createCompiler } from '../eval/compile-repo.ts';
import { resolvePackageFile } from '../models.ts';
import { writeContextShim } from './context-shim.ts';
import { deepProps, fallbackContextMap, isMissingPropError } from './deep-props.ts';

type IsolatedResult = {
  ok: boolean;
  error?: string;
  invoked?: number;
  subscriberStarts?: number;
  subscriberStops?: number;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isClass(value: unknown): value is new (...args: unknown[]) => unknown {
  return typeof value === 'function' && /^class\s/.test(Function.prototype.toString.call(value));
}

function writeReactivityProbe(dir: string): { href: string; probeHref: string } {
  const actual = pathToFileURL(resolvePackageFile('svelte', 'src', 'reactivity', 'index-client.js')).href;
  const probeFile = join(dir, `reactivity-probe-${Date.now()}-${Math.random().toString(16).slice(2)}.js`);
  writeFileSync(
    probeFile,
    `import * as actual from '${actual}';
let starts = 0;
let stops = 0;
export function createSubscriber(start) {
  return actual.createSubscriber((update) => {
    starts += 1;
    const teardown = start(update);
    if (typeof teardown === 'function') {
      return () => {
        stops += 1;
        teardown();
      };
    }
    return teardown;
  });
}
export function __subscriberProbe() {
  return { starts, stops };
}
export const MediaQuery = actual.MediaQuery;
export const SvelteDate = actual.SvelteDate;
export const SvelteSet = actual.SvelteSet;
export const SvelteMap = actual.SvelteMap;
export const SvelteURL = actual.SvelteURL;
export const SvelteURLSearchParams = actual.SvelteURLSearchParams;
export const createSubscriberProbe = __subscriberProbe;
`
  );
  return { href: pathToFileURL(probeFile).href, probeHref: pathToFileURL(probeFile).href };
}

function constructArgs(): unknown[][] {
  return [[], ['key'], ['key', 'fallback'], [deepProps()], [deepProps(), deepProps()]];
}

async function executeModule(repo: string, file: string): Promise<IsolatedResult> {
  await ensureDom();
  const svelte = await loadSvelte();
  const client = (await import(
    pathToFileURL(resolvePackageFile('svelte', 'src', 'internal', 'client', 'index.js')).href
  )) as {
    effect_root: (fn: () => void) => () => void;
    user_effect: (fn: () => void | (() => void)) => void;
  };
  const probeDir = join(tmpdir(), 'svelte-tla-probe');
  mkdirSync(probeDir, { recursive: true });
  const probeInDir = writeReactivityProbe(probeDir);
  const href = createCompiler(repo, { reactivityProbeHref: probeInDir.href }).emit(file);
  let invoked = 0;
  try {
    const mod = (await import(href)) as Record<string, unknown>;
    invoked += 1;
    const stop = client.effect_root(() => {
      for (const value of Object.values(mod)) {
        if (isClass(value)) {
          for (const args of constructArgs()) {
            try {
              const instance = new value(...args) as Record<string, unknown>;
              invoked += 1;
              const keys = new Set<string>([
                ...Object.getOwnPropertyNames(instance),
                ...Object.getOwnPropertyNames(Object.getPrototypeOf(instance) ?? {})
              ]);
              client.user_effect(() => {
                for (const key of keys) {
                  if (key === 'constructor') continue;
                  try {
                    const prop = instance[key];
                    if (typeof prop === 'function') {
                      try {
                        (prop as () => unknown).call(instance);
                      } catch {
                        /* optional */
                      }
                    } else {
                      void prop;
                    }
                  } catch {
                    /* optional getter */
                  }
                }
              });
              break;
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              if (message.includes('state_unsafe_mutation') || message.includes('effect_update_depth_exceeded')) throw error;
            }
          }
          continue;
        }
        if (typeof value !== 'function') continue;
        try {
          const result = (value as () => unknown)();
          invoked += 1;
          if (typeof result === 'function') {
            client.user_effect(() => {
              (result as () => void)();
            });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes('state_unsafe_mutation') || message.includes('effect_update_depth_exceeded')) throw error;
          try {
            const result = (value as (arg: EventTarget) => unknown)(new EventTarget());
            invoked += 1;
            if (typeof result === 'function') {
              client.user_effect(() => {
                (result as () => void)();
              });
            }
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
    const probeMod = (await import(probeInDir.probeHref)) as {
      __subscriberProbe: () => { starts: number; stops: number };
    };
    const counts = probeMod.__subscriberProbe();
    return {
      ok: true,
      invoked,
      subscriberStarts: counts.starts,
      subscriberStops: counts.stops
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error), invoked };
  }
}

async function mountComponent(repo: string, file: string): Promise<IsolatedResult> {
  await ensureDom();
  await loadSvelte();
  const shimHref = writeContextShim();
  const { mount, unmount, flushSync } = (await import(shimHref)) as {
    mount: typeof import('svelte').mount;
    unmount: typeof import('svelte').unmount;
    flushSync: typeof import('svelte').flushSync;
  };
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const href = createCompiler(repo, { svelteClientHref: shimHref }).emit(file);
    const mod = (await import(href)) as { default: unknown };
    const attempts: Record<string, unknown>[] = [{}, deepProps()];
    let lastError: unknown;
    for (const props of attempts) {
      try {
        const instance = mount(mod.default as never, {
          target,
          props: props as never,
          context: fallbackContextMap() as never
        });
        flushSync();
        await Promise.resolve();
        flushSync();
        unmount(instance);
        flushSync();
        target.remove();
        return { ok: true, invoked: 1 };
      } catch (error) {
        lastError = error;
        const message = errorMessage(error);
        if (!isMissingPropError(message) && props === attempts[attempts.length - 1]) break;
      }
    }
    target.remove();
    return { ok: false, error: errorMessage(lastError ?? 'mount failed') };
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
