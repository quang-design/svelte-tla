import type { TraceObservation, TraceValue } from '../types.ts';
import { compileClientComponent, compileServerComponent, compileServerModule, loadClientComponent, loadClientModule } from './compile.ts';
import { ensureDom, loadSvelte } from './runtime.ts';
import { runServerTrace } from './server-run.ts';

type Snap = Record<string, TraceValue>;

function rng(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rand: () => number, items: T[]): T {
  return items[Math.floor(rand() * items.length)] as T;
}

function step(action: string | undefined, state: Snap): TraceObservation {
  return action === undefined ? { state } : { action, state };
}

export async function fuzzStateRaw(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      rawN: () => number;
      deepN: () => number;
      mutateRaw: (v: number) => void;
      replaceRaw: (v: number) => void;
      mutateDeep: (v: number) => void;
      snapshot: () => { n: number };
      rawSeen: () => number;
      deepSeen: () => number;
      rawRuns: () => number;
      deepRuns: () => number;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    export function start() {
      let raw = $state.raw({ n: 0 });
      let deep = $state({ n: 0 });
      let rawSeen = -1, deepSeen = -1, rawRuns = 0, deepRuns = 0;
      const destroy = $effect.root(() => {
        $effect(() => { rawSeen = raw.n; rawRuns += 1; });
        $effect(() => { deepSeen = deep.n; deepRuns += 1; });
      });
      return {
        rawN: () => raw.n,
        deepN: () => deep.n,
        mutateRaw: (v) => { raw.n = v; },
        replaceRaw: (v) => { raw = { n: v }; },
        mutateDeep: (v) => { deep.n = v; },
        snapshot: () => $state.snapshot(deep),
        rawSeen: () => rawSeen,
        deepSeen: () => deepSeen,
        rawRuns: () => rawRuns,
        deepRuns: () => deepRuns,
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    `fuzz-state-raw-${seed}`
  );
  const s = api.start();
  let rawPending = true;
  let deepPending = true;
  let rawMutated = false;
  let rawGen = 0;
  let rawSeenGen = -1;
  let snapN = -1;
  let snapTaken = false;
  let snapFresh = false;
  let writes = 0;
  let flushes = 0;
  let started = false;
  let snapObj: { n: number } | undefined;
  const snap = (): Snap => ({
    rawN: s.rawN(),
    deepN: s.deepN(),
    rawSeen: started ? s.rawSeen() : -1,
    deepSeen: started ? s.deepSeen() : -1,
    rawPending,
    deepPending,
    rawMutated,
    rawGen,
    rawSeenGen,
    snapN,
    snapTaken,
    snapFresh,
    writes,
    flushes,
    started
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['MutateRaw', 'ReplaceRaw', 'MutateDeep', 'Snapshot', 'MutateSnap', 'Flush'] as const);
    if (op === 'MutateRaw' && writes < 2) {
      const next = 1 - s.rawN();
      s.mutateRaw(next);
      rawMutated = true;
      rawGen += 1;
      writes += 1;
      trace.push(step('MutateRaw', snap()));
    } else if (op === 'ReplaceRaw' && writes < 2) {
      const next = 1 - s.rawN();
      s.replaceRaw(next);
      rawPending = true;
      rawMutated = false;
      rawGen += 1;
      writes += 1;
      trace.push(step('ReplaceRaw', snap()));
    } else if (op === 'MutateDeep' && writes < 2) {
      const next = 1 - s.deepN();
      s.mutateDeep(next);
      deepPending = true;
      writes += 1;
      snapFresh = false;
      trace.push(step('MutateDeep', snap()));
    } else if (op === 'Snapshot') {
      snapObj = s.snapshot();
      snapN = snapObj.n;
      snapTaken = true;
      snapFresh = true;
      trace.push(step('Snapshot', snap()));
    } else if (op === 'MutateSnap' && snapTaken && snapObj) {
      snapObj.n = 1 - snapObj.n;
      snapN = snapObj.n;
      snapFresh = false;
      if (s.deepN() !== snapN && snapFresh) throw new Error('snapshot wrote through');
      trace.push(step('MutateSnap', snap()));
    } else if (op === 'Flush' && flushes < 2) {
      const beforeRaw = s.rawRuns();
      const beforeDeep = s.deepRuns();
      s.flush();
      flushes += 1;
      started = true;
      if (rawPending) {
        rawPending = false;
        rawMutated = false;
        rawSeenGen = rawGen;
      } else if (s.rawRuns() !== beforeRaw) {
        throw new Error('raw nested mutate retriggered');
      }
      if (deepPending) deepPending = false;
      else if (s.deepRuns() !== beforeDeep) throw new Error('clean deep retriggered');
      trace.push(step('Flush', snap()));
    }
  }
  s.destroy();
  return trace;
}

export async function fuzzProps(seed: number, steps: number): Promise<TraceObservation[]> {
  await ensureDom();
  const rand = rng(seed);
  const bindHref = compileClientComponent(
    `<script>
      let { value = $bindable(0) } = $props();
      export function get() { return value; }
      export function set(v) { value = v; }
    </script>`,
    `fuzz-props-bind-${seed}`
  );
  const plainHref = compileClientComponent(
    `<script>
      let { value = 0 } = $props();
      export function get() { return value; }
      export function set(v) { value = v; }
    </script>`,
    `fuzz-props-plain-${seed}`
  );
  const Parent = await loadClientComponent<{ default: unknown }>(
    `<script>
      import BindChild from ${JSON.stringify(bindHref)};
      import PlainChild from ${JSON.stringify(plainHref)};
      let { bindable } = $props();
      let value = $state(0);
      let child;
      export function parent() { return value; }
      export function childGet() { return child.get(); }
      export function parentSet(v) { value = v; }
      export function childSet(v) { child.set(v); }
    </script>
    {#if bindable}
      <BindChild bind:value bind:this={child} />
    {:else}
      <PlainChild {value} bind:this={child} />
    {/if}`,
    `fuzz-props-parent-${seed}`
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  let bindable = rand() < 0.5;
  let parent = 0;
  let child = 0;
  let overridden = false;
  let instance: { parent: () => number; childGet: () => number; parentSet: (v: number) => void; childSet: (v: number) => void } | undefined;
  const mountNow = () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    instance = mount(Parent.default as never, { target, props: { bindable } }) as typeof instance;
    flushSync();
    parent = instance!.parent();
    child = instance!.childGet();
  };
  mountNow();
  const snap = (): Snap => ({ parent, child, bindable, overridden });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['ParentWrite', 'ChildWrite'] as const);
    if (op === 'ParentWrite') {
      const next = 1 - parent;
      instance!.parentSet(next);
      flushSync();
      parent = instance!.parent();
      child = instance!.childGet();
      overridden = false;
      trace.push(step('ParentWrite', snap()));
    } else if (op === 'ChildWrite') {
      const next = 1 - child;
      instance!.childSet(next);
      flushSync();
      parent = instance!.parent();
      child = instance!.childGet();
      overridden = !bindable && child !== parent;
      trace.push(step('ChildWrite', snap()));
    }
  }
  unmount(instance as never);
  return trace;
}

export async function fuzzOnDestroy(seed: number, steps: number): Promise<TraceObservation[]> {
  await ensureDom();
  const rand = rng(seed);
  const api = await loadClientComponent<{ default: unknown }>(
    `<script>
      import { onMount, onDestroy } from 'svelte';
      let { log } = $props();
      onMount(() => {
        log.push('mount');
        return () => log.push('mount-clean');
      });
      onDestroy(() => log.push('destroy'));
    </script>
    <div></div>`,
    `fuzz-on-destroy-${seed}`
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  let mounted = false;
  let mountRuns = 0;
  let destroyRuns = 0;
  let mountCleans = 0;
  let instance: unknown;
  const snap = (): Snap => ({ mounted, mountRuns, destroyRuns, mountCleans });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['Mount', 'Unmount'] as const);
    if (op === 'Mount' && !mounted && mountRuns < 2) {
      const log: string[] = [];
      const target = document.createElement('div');
      document.body.appendChild(target);
      instance = mount(api.default as never, { target, props: { log } });
      flushSync();
      if (log.join(',') !== 'mount') throw new Error(`onDestroy mount log ${log.join(',')}`);
      mounted = true;
      mountRuns += 1;
      trace.push(step('Mount', snap()));
    } else if (op === 'Unmount' && mounted) {
      unmount(instance as never);
      flushSync();
      mounted = false;
      destroyRuns += 1;
      mountCleans += 1;
      trace.push(step('Unmount', snap()));
    }
  }
  if (mounted) unmount(instance as never);
  return trace;
}

export async function fuzzContext(seed: number, steps: number): Promise<TraceObservation[]> {
  await ensureDom();
  const rand = rng(seed);
  const childHref = compileClientComponent(
    `<script>
      import { getContext, hasContext, setContext } from 'svelte';
      let { log, override } = $props();
      if (override) setContext('k', 2);
      log.has = hasContext('k');
      log.got = log.has ? getContext('k') : -1;
    </script>
    <div></div>`,
    `fuzz-ctx-child-${seed}`
  );
  const Parent = await loadClientComponent<{ default: unknown }>(
    `<script>
      import Child from ${JSON.stringify(childHref)};
      import { setContext } from 'svelte';
      let { log, parentVal, override, setParent } = $props();
      if (setParent) setContext('k', parentVal);
    </script>
    <Child {log} {override} />`,
    `fuzz-ctx-parent-${seed}`
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  let parentVal = -1;
  let override = false;
  let mounted = false;
  let has = false;
  let got = -1;
  let instance: unknown;
  const snap = (): Snap => ({ parentVal, override, mounted, has, got });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['SetParent', 'ClearParent', 'MountChild', 'UnmountChild'] as const);
    if (op === 'SetParent' && !mounted) {
      parentVal = Math.floor(rand() * 2);
      trace.push(step('SetParent', snap()));
    } else if (op === 'ClearParent' && !mounted && parentVal !== -1) {
      parentVal = -1;
      trace.push(step('ClearParent', snap()));
    } else if (op === 'MountChild' && !mounted) {
      override = rand() < 0.5;
      const log = { has: false, got: -1 };
      const target = document.createElement('div');
      document.body.appendChild(target);
      instance = mount(Parent.default as never, {
        target,
        props: { log, parentVal: parentVal === -1 ? 0 : parentVal, override, setParent: parentVal !== -1 }
      });
      flushSync();
      mounted = true;
      has = log.has;
      got = log.got;
      trace.push(step('MountChild', snap()));
    } else if (op === 'UnmountChild' && mounted) {
      unmount(instance as never);
      flushSync();
      mounted = false;
      override = false;
      has = false;
      got = -1;
      trace.push(step('UnmountChild', snap()));
    }
  }
  if (mounted) unmount(instance as never);
  return trace;
}

export async function fuzzAttach(seed: number, steps: number): Promise<TraceObservation[]> {
  await ensureDom();
  const rand = rng(seed);
  const api = await loadClientComponent<{ default: unknown }>(
    `<script>
      let { log } = $props();
      let n = $state(0);
      export function set(v) { n = v; }
      function att(node) {
        const v = n;
        log.push('attach:' + v);
        return () => log.push('clean:' + v);
      }
    </script>
    <div {@attach att}></div>`,
    `fuzz-attach-${seed}`
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  let mounted = false;
  let n = 0;
  let dirty = false;
  let runs = 0;
  let cleans = 0;
  let lastN = -1;
  let viaHelper = false;
  let inflight = false;
  let cancelled = false;
  let late = 0;
  let instance: { set: (v: number) => void } | undefined;
  const snap = (): Snap => ({
    mounted,
    n,
    dirty,
    runs,
    cleans,
    lastN,
    viaHelper,
    inflight,
    cancelled,
    late
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, [
      'Mount',
      'Write',
      'Flush',
      'Unmount',
      'CallHelper',
      'StartAsyncDirect',
      'StartAsyncViaHelper',
      'ResolveAsync'
    ] as const);
    if (op === 'Mount' && !mounted && runs < 2) {
      const log: string[] = [];
      const target = document.createElement('div');
      document.body.appendChild(target);
      instance = mount(api.default as never, { target, props: { log } }) as typeof instance;
      flushSync();
      mounted = true;
      dirty = false;
      runs += 1;
      lastN = n;
      viaHelper = false;
      inflight = false;
      cancelled = false;
      trace.push(step('Mount', snap()));
    } else if (op === 'Write' && mounted) {
      n = 1 - n;
      instance!.set(n);
      dirty = true;
      trace.push(step('Write', snap()));
    } else if (op === 'CallHelper' && mounted && !viaHelper) {
      viaHelper = true;
      trace.push(step('CallHelper', snap()));
    } else if (op === 'StartAsyncDirect' && mounted && !inflight) {
      inflight = true;
      cancelled = false;
      trace.push(step('StartAsyncDirect', snap()));
    } else if (op === 'StartAsyncViaHelper' && mounted && viaHelper && !inflight) {
      inflight = true;
      cancelled = false;
      trace.push(step('StartAsyncViaHelper', snap()));
    } else if (op === 'Flush' && mounted && dirty && runs < 2) {
      flushSync();
      dirty = false;
      runs += 1;
      cleans += 1;
      lastN = n;
      viaHelper = false;
      if (inflight) cancelled = true;
      trace.push(step('Flush', snap()));
    } else if (op === 'Unmount' && mounted) {
      unmount(instance as never);
      flushSync();
      mounted = false;
      dirty = false;
      cleans += 1;
      viaHelper = false;
      if (inflight) cancelled = true;
      trace.push(step('Unmount', snap()));
    } else if (op === 'ResolveAsync' && inflight) {
      inflight = false;
      if (!mounted && !cancelled) late += 1;
      trace.push(step('ResolveAsync', snap()));
    }
  }
  if (mounted) unmount(instance as never);
  return trace;
}

export async function fuzzReactiveBuiltins(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      mapSet: () => void;
      setAdd: () => void;
      urlSet: () => void;
      dateSet: () => void;
      flush: () => void;
      seen: () => { map: boolean; set: boolean; url: boolean; date: boolean };
      destroy: () => void;
    };
  }>(
    `
    import { SvelteMap, SvelteSet, SvelteURL, SvelteDate } from 'svelte/reactivity';
    import { flushSync } from 'svelte';
    export function start() {
      const map = new SvelteMap();
      const set = new SvelteSet();
      const url = new SvelteURL('https://example.com/');
      const date = new SvelteDate(0);
      let mapSeen = false, setSeen = false, urlSeen = false, dateSeen = false;
      const destroy = $effect.root(() => {
        $effect(() => { mapSeen = map.size > 0; });
        $effect(() => { setSeen = set.size > 0; });
        $effect(() => { urlSeen = url.search !== ''; });
        $effect(() => { dateSeen = date.getTime() !== 0; });
      });
      return {
        mapSet: () => map.set('a', 1),
        setAdd: () => set.add('a'),
        urlSet: () => { url.search = '?q=1'; },
        dateSet: () => date.setTime(1),
        flush: () => flushSync(),
        seen: () => ({ map: mapSeen, set: setSeen, url: urlSeen, date: dateSeen }),
        destroy
      };
    }
    `,
    `fuzz-builtins-${seed}`
  );
  const s = api.start();
  let mapOn = false;
  let setOn = false;
  let urlOn = false;
  let dateOn = false;
  let pending = true;
  let started = false;
  let writes = 0;
  let flushes = 0;
  const snap = (): Snap => {
    const seen = started ? s.seen() : { map: false, set: false, url: false, date: false };
    return {
      mapOn, setOn, urlOn, dateOn,
      mapSeen: seen.map, setSeen: seen.set, urlSeen: seen.url, dateSeen: seen.date,
      pending, started, writes, flushes
    };
  };
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['MutateMap', 'MutateSet', 'MutateUrl', 'MutateDate', 'Flush'] as const);
    if (op === 'MutateMap' && !mapOn && writes < 4) {
      s.mapSet(); mapOn = true; pending = true; writes += 1;
      trace.push(step('MutateMap', snap()));
    } else if (op === 'MutateSet' && !setOn && writes < 4) {
      s.setAdd(); setOn = true; pending = true; writes += 1;
      trace.push(step('MutateSet', snap()));
    } else if (op === 'MutateUrl' && !urlOn && writes < 4) {
      s.urlSet(); urlOn = true; pending = true; writes += 1;
      trace.push(step('MutateUrl', snap()));
    } else if (op === 'MutateDate' && !dateOn && writes < 4) {
      s.dateSet(); dateOn = true; pending = true; writes += 1;
      trace.push(step('MutateDate', snap()));
    } else if (op === 'Flush' && flushes < 4) {
      s.flush();
      flushes += 1;
      started = true;
      pending = false;
      trace.push(step('Flush', snap()));
    }
  }
  s.destroy();
  return trace;
}

export async function fuzzModuleState(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    get: () => number;
    set: (v: number) => void;
    Box: new () => { v: number };
    start: (box: { v: number }) => {
      seenM: () => number;
      seenC: () => number;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    let n = $state(0);
    export function get() { return n; }
    export function set(v) { n = v; }
    export class Box { v = $state(0); }
    export function start(box) {
      let seenM = -1, seenC = -1;
      const destroy = $effect.root(() => {
        $effect(() => { seenM = n; });
        $effect(() => { seenC = box.v; });
      });
      return { seenM: () => seenM, seenC: () => seenC, flush: () => flushSync(), destroy };
    }
    `,
    `fuzz-module-state-${seed}`
  );
  const box = new api.Box();
  const s = api.start(box);
  let pendingM = true;
  let pendingC = true;
  let writes = 0;
  let flushes = 0;
  let started = false;
  const snap = (): Snap => ({
    moduleN: api.get(),
    classN: box.v,
    seenM: started ? s.seenM() : -1,
    seenC: started ? s.seenC() : -1,
    pendingM,
    pendingC,
    writes,
    flushes,
    started
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['WriteModule', 'WriteClass', 'Flush'] as const);
    if (op === 'WriteModule' && writes < 2) {
      const next = 1 - api.get();
      api.set(next);
      pendingM = true;
      writes += 1;
      trace.push(step('WriteModule', snap()));
    } else if (op === 'WriteClass' && writes < 2) {
      box.v = 1 - box.v;
      pendingC = true;
      writes += 1;
      trace.push(step('WriteClass', snap()));
    } else if (op === 'Flush' && flushes < 2) {
      s.flush();
      flushes += 1;
      started = true;
      pendingM = false;
      pendingC = false;
      trace.push(step('Flush', snap()));
    }
  }
  s.destroy();
  return trace;
}

export async function fuzzSsr(seed: number, steps: number): Promise<TraceObservation[]> {
  const modHref = compileServerModule(
    `let n = $state(0);
     export function get() { return n; }
     export function set(v) { n = v; }`,
    `fuzz-ssr-mod-${seed}`
  );
  const compHref = compileServerComponent(
    `<script>
      import { onMount, onDestroy } from 'svelte';
      import { get } from ${JSON.stringify(modHref)};
      let { log } = $props();
      $effect(() => { log.effect += 1; });
      onMount(() => { log.mount += 1; });
      onDestroy(() => { log.destroy += 1; });
    </script>
    <div>{get()}</div>`,
    `fuzz-ssr-comp-${seed}`
  );
  const modRel = './' + modHref.split('/').pop();
  const compRel = './' + compHref.split('/').pop();
  return runServerTrace(
    `
    import { render } from 'svelte/server';
    import * as mod from ${JSON.stringify(modRel)};
    import Comp from ${JSON.stringify(compRel)};
    const seed = ${seed};
    const steps = ${steps};
    let t = seed >>> 0;
    const rand = () => {
      t += 0x6d2b79f5;
      let r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (items) => items[Math.floor(rand() * items.length)];
    let renders = 0, lastBody = -1, destroyRuns = 0, wrote = false;
    const snap = () => ({
      renders, moduleN: mod.get(), lastBody, effectRuns: 0, mountRuns: 0, destroyRuns, wrote
    });
    const trace = [{ state: snap() }];
    for (let i = 0; i < steps; i += 1) {
      const op = pick(['Render', 'WriteModule']);
      if (op === 'Render' && renders < 2) {
        const log = { effect: 0, mount: 0, destroy: 0 };
        const out = render(Comp, { props: { log } });
        if (!String(out.body).includes(String(mod.get()))) throw new Error('ssr body missed module');
        if (log.effect !== 0 || log.mount !== 0) throw new Error('ssr ran client lifecycle');
        renders += 1;
        destroyRuns += log.destroy;
        lastBody = mod.get();
        wrote = false;
        trace.push({ action: 'Render', state: snap() });
      } else if (op === 'WriteModule') {
        const next = 1 - mod.get();
        mod.set(next);
        wrote = true;
        trace.push({ action: 'WriteModule', state: snap() });
      }
    }
    if (trace.length < 2) {
      const log = { effect: 0, mount: 0, destroy: 0 };
      const out = render(Comp, { props: { log } });
      void out.body;
      renders += 1;
      destroyRuns += log.destroy;
      lastBody = mod.get();
      wrote = false;
      trace.push({ action: 'Render', state: snap() });
    }
    console.log(JSON.stringify(trace));
    `,
    `fuzz-ssr-${seed}`
  );
}
