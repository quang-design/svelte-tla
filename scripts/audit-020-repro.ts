import { ensureDom, loadSvelte } from '../src/harness/runtime.ts';
import { createCompiler } from '../src/eval/compile-repo.ts';
import { compileClientComponent, compileClientModule } from '../src/harness/compile.ts';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

async function mountLiveWaveform(resolveBeforeUnmount: boolean) {
  await ensureDom();
  const svelte = await loadSvelte();
  let resolveStream: ((stream: { getTracks: () => Array<{ stop: () => void }> }) => void) | undefined;
  let stopCalls = 0;
  let readyCalls = 0;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia() {
        return new Promise((resolve) => {
          resolveStream = resolve;
        });
      }
    }
  });
  const repo = 'evals/.cache/shadcn-svelte';
  const file = `${repo}/docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte`;
  const href = createCompiler(repo).emit(file);
  const mod = (await import(`${href}?t=${Date.now()}${Math.random()}`)) as { default: unknown };
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = svelte.mount(mod.default as never, {
    target,
    props: {
      active: true,
      onStreamReady() {
        readyCalls += 1;
      }
    } as never
  });
  svelte.flushSync();
  const stream = {
    getTracks() {
      return [
        {
          stop() {
            stopCalls += 1;
          }
        }
      ];
    }
  };
  if (resolveBeforeUnmount) {
    resolveStream?.(stream);
    await Promise.resolve();
    await Promise.resolve();
  }
  svelte.unmount(instance);
  svelte.flushSync();
  if (!resolveBeforeUnmount) {
    resolveStream?.(stream);
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  target.remove();
  return { resolveBeforeUnmount, readyCalls, stopCalls };
}

async function controlCycle(): Promise<string> {
  await ensureDom();
  const svelte = await loadSvelte();
  try {
    const componentHref = compileClientComponent(
      `<script>
  let n = $state(0);
  $effect(() => { n = n + 1; });
</script>
<p>{n}</p>`,
      'audit-cycle-control-component'
    );
    const mod = (await import(componentHref)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    svelte.mount(mod.default as never, { target });
    svelte.flushSync();
    return 'no throw';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function controlDerived(): Promise<string> {
  await ensureDom();
  const svelte = await loadSvelte();
  const href = compileClientModule(
    `let n = $state(0);
let d = $derived.by(() => { n += 1; return n; });
export function read() { return d; }`,
    'audit-derived-control'
  );
  const client = (await import(
    pathToFileURL(join(process.cwd(), 'node_modules/svelte/src/internal/client/index.js')).href
  )) as { effect_root: (fn: () => void) => () => void };
  try {
    const mod = (await import(href)) as { read: () => number };
    const stop = client.effect_root(() => {
      mod.read();
    });
    svelte.flushSync();
    stop();
    return 'no throw';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function carouselLiveRef(): Promise<number> {
  await ensureDom();
  const svelte = await loadSvelte();
  const href = compileClientComponent(
    `<script>
  let carouselState = $state({
    api: {
      off() {
        globalThis.__svelteTlaCarouselOff = (globalThis.__svelteTlaCarouselOff ?? 0) + 1;
      }
    }
  });
  $effect(() => {
    return () => {
      carouselState.api?.off("select", () => {});
    };
  });
</script>`,
    'audit-carousel-live'
  );
  const g = globalThis as { __svelteTlaCarouselOff?: number };
  g.__svelteTlaCarouselOff = 0;
  const mod = (await import(href)) as { default: unknown };
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = svelte.mount(mod.default as never, { target });
  svelte.flushSync();
  svelte.unmount(instance);
  svelte.flushSync();
  target.remove();
  return g.__svelteTlaCarouselOff ?? 0;
}

const before = await mountLiveWaveform(true);
const after = await mountLiveWaveform(false);
console.log(JSON.stringify({
  cycle: await controlCycle(),
  derived: await controlDerived(),
  carouselOffCalls: await carouselLiveRef(),
  liveWaveformResolveBeforeUnmount: before,
  liveWaveformResolveAfterUnmount: after
}, null, 2));
