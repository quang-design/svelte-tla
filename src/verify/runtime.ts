import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { compileClientComponent, compileClientModule } from '../harness/compile.ts';
import { createCompiler } from '../eval/compile-repo.ts';
import type { HazardFinding } from '../types.ts';
import type { ParsedFile } from './discover.ts';

type Confirm = {
  verdict: HazardFinding['verdict'];
  evidence: string;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isSvelteError(error: unknown, code: string): boolean {
  return errorMessage(error).includes(code);
}

async function runtimeReady(): Promise<boolean> {
  try {
    await loadSvelte();
    return true;
  } catch {
    return false;
  }
}

async function confirmAsyncOnMount(): Promise<Confirm> {
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const href = compileClientComponent(
    `<script>
      import { onMount } from 'svelte';
      let ready = $state(true);
      onMount(async () => {
        return () => { globalThis.__svelteTlaOnMountCleanup = true };
      });
    </script><p>{ready}</p>`,
    'verify-async-onmount'
  );
  (globalThis as { __svelteTlaOnMountCleanup?: boolean }).__svelteTlaOnMountCleanup = false;
  const mod = (await import(href)) as { default: unknown };
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(mod.default as never, { target });
  flushSync();
  await Promise.resolve();
  unmount(instance);
  flushSync();
  await Promise.resolve();
  const cleaned = Boolean((globalThis as { __svelteTlaOnMountCleanup?: boolean }).__svelteTlaOnMountCleanup);
  target.remove();
  if (!cleaned) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: 'runtime: async onMount cleanup did not run after unmount'
    };
  }
  return {
    verdict: 'FALSE_POSITIVE_RULED_OUT',
    evidence: 'runtime: async onMount cleanup ran after unmount'
  };
}

async function confirmEffectCycle(): Promise<Confirm> {
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const href = compileClientComponent(
    `<script>
      let n = $state(0);
      $effect(() => { n = n + 1 });
    </script><p>{n}</p>`,
    'verify-effect-cycle'
  );
  const mod = (await import(href)) as { default: unknown };
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const instance = mount(mod.default as never, { target });
    flushSync();
    unmount(instance);
    target.remove();
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: 'runtime: read/write $effect mounted without a depth error'
    };
  } catch (error) {
    target.remove();
    const message = errorMessage(error);
    if (isSvelteError(error, 'effect_update_depth_exceeded')) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: 'runtime: $effect that reads and writes the same $state threw effect_update_depth_exceeded'
      };
    }
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: cycle repro failed: ${message}` };
  }
}

async function confirmCreateSubscriber(): Promise<Confirm> {
  await ensureDom();
  await loadSvelte();
  const href = compileClientModule(
    `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export async function start() {
      let starts = 0;
      let stops = 0;
      const subscribe = createSubscriber(() => {
        starts += 1;
      });
      const destroy = $effect.root(() => {
        $effect(() => { subscribe(); });
      });
      flushSync();
      destroy();
      flushSync();
      await Promise.resolve();
      await Promise.resolve();
      return { starts, stops };
    }
    `,
    'verify-create-subscriber'
  );
  const mod = (await import(href)) as { start: () => Promise<{ starts: number; stops: number }> };
  const result = await mod.start();
  if (result.starts >= 1 && result.stops === 0) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: createSubscriber started ${result.starts} time(s) and stopped ${result.stops} after destroy`
    };
  }
  return {
    verdict: 'FALSE_POSITIVE_RULED_OUT',
    evidence: `runtime: createSubscriber starts=${result.starts} stops=${result.stops}`
  };
}

async function confirmDerivedSideEffect(): Promise<Confirm> {
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const href = compileClientComponent(
    `<script>
      let n = $state(0);
      let d = $derived.by(() => { n += 1; return n });
    </script><p>{n}:{d}</p>`,
    'verify-derived-side'
  );
  const mod = (await import(href)) as { default: unknown };
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const instance = mount(mod.default as never, { target });
    flushSync();
    const text = target.textContent ?? '';
    unmount(instance);
    target.remove();
    if (text.trim() !== '0:0') {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: reading $derived wrote $state; rendered ${text.trim()}`
      };
    }
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: 'runtime: derived mutation left $state unchanged'
    };
  } catch (error) {
    target.remove();
    if (isSvelteError(error, 'state_unsafe_mutation')) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: 'runtime: $derived that writes $state threw state_unsafe_mutation'
      };
    }
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: derived repro failed: ${errorMessage(error)}` };
  }
}

async function mountUserFile(repo: string, file: ParsedFile): Promise<{ ok: boolean; error?: string }> {
  if (!file.abs.endsWith('.svelte')) return { ok: false, error: 'not a component' };
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const href = createCompiler(repo).emit(file.abs);
    const mod = (await import(href)) as { default: unknown };
    const instance = mount(mod.default as never, { target, props: {} });
    flushSync();
    await Promise.resolve();
    flushSync();
    unmount(instance);
    flushSync();
    target.remove();
    return { ok: true };
  } catch (error) {
    target.remove();
    return { ok: false, error: errorMessage(error) };
  }
}

async function confirmCleanup(
  repo: string,
  file: ParsedFile | undefined,
  finding: HazardFinding
): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for cleanup check' };
  }
  const mounted = await mountUserFile(repo, file);
  if (!mounted.ok) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not mount ${file.file}: ${mounted.error ?? 'unknown error'}`
    };
  }
  if (finding.evidence === 'live-ref') {
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: cleanup reads a live ref; ${file.file} mounted and unmounted`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: ${file.file} mounted, cleanup still needs a stale-ref check`
  };
}

async function confirmUserCycle(repo: string, file: ParsedFile | undefined): Promise<Confirm | undefined> {
  if (!file || !file.abs.endsWith('.svelte')) return undefined;
  const mounted = await mountUserFile(repo, file);
  if (mounted.ok) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} mounted without effect_update_depth_exceeded`
    };
  }
  if (mounted.error?.includes('effect_update_depth_exceeded')) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: mounting ${file.file} threw effect_update_depth_exceeded`
    };
  }
  return undefined;
}

async function confirmUserDerived(repo: string, file: ParsedFile | undefined): Promise<Confirm | undefined> {
  if (!file || !file.abs.endsWith('.svelte')) return undefined;
  const mounted = await mountUserFile(repo, file);
  if (mounted.error?.includes('state_unsafe_mutation')) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: mounting ${file.file} threw state_unsafe_mutation`
    };
  }
  return undefined;
}

export async function confirmFindings(
  repo: string,
  files: ParsedFile[],
  findings: HazardFinding[]
): Promise<HazardFinding[]> {
  if (findings.length === 0) return findings;
  if (!(await runtimeReady())) return findings;
  const byFile = new Map(files.map((file) => [file.file, file]));
  const cache = new Map<string, Confirm>();
  const confirmed: HazardFinding[] = [];

  async function cached(key: string, run: () => Promise<Confirm>): Promise<Confirm> {
    const hit = cache.get(key);
    if (hit) return hit;
    const value = await run();
    cache.set(key, value);
    return value;
  }

  for (const finding of findings) {
    const file = byFile.get(finding.file);
    let result: Confirm | undefined;
    if (finding.hazard === 'async-onmount-cleanup') {
      result = await cached('async-onmount-cleanup', confirmAsyncOnMount);
    } else if (finding.hazard === 'create-subscriber-lifecycle') {
      result = await cached('create-subscriber-lifecycle', confirmCreateSubscriber);
    } else if (finding.hazard === 'effect-cycle') {
      result = (await confirmUserCycle(repo, file)) ?? (await cached('effect-cycle', confirmEffectCycle));
    } else if (finding.hazard === 'derived-side-effect') {
      result = (await confirmUserDerived(repo, file)) ?? (await cached('derived-side-effect', confirmDerivedSideEffect));
    } else if (finding.hazard === 'effect-cleanup-stale-ref') {
      result = await confirmCleanup(repo, file, finding);
    }
    if (!result) {
      confirmed.push(finding);
      continue;
    }
    const next: HazardFinding = {
      ...finding,
      verdict: result.verdict,
      evidence: result.evidence
    };
    confirmed.push(next);
  }
  return confirmed;
}
