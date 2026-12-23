import { conformFamily } from '../checker.ts';
import { loadFamily } from '../models.ts';
import type { CheckVerdict, TraceObservation, TraceValue } from '../types.ts';
import { loadClientComponent, loadClientModule } from './compile.ts';
import {
  fuzzKitControlFlow,
  fuzzKitForms,
  fuzzKitLoad,
  fuzzKitNavigate,
  fuzzKitSsrIsolation,
  fuzzStaleAsyncWrite
} from './kit-fuzz.ts';
import {
  fuzzAttach,
  fuzzContext,
  fuzzModuleState,
  fuzzOnDestroy,
  fuzzProps,
  fuzzReactiveBuiltins,
  fuzzSsr,
  fuzzStateRaw
} from './svelte5-fuzz.ts';
import { ensureDom, loadSvelte, microtask } from './runtime.ts';

export type FuzzResult = {
  family: string;
  seed: number;
  ops: number;
  traces: number;
  verdict: CheckVerdict;
  trace: TraceObservation[];
};

type Snap = Record<string, TraceValue>;

function step(action: string | undefined, state: Snap): TraceObservation {
  return action === undefined ? { state } : { action, state };
}

function encodeValue(value: number): number {
  return Number.isNaN(value) ? -1 : value === 0 ? 0 : value;
}

export function rng(seed: number): () => number {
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

async function fuzzState(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      get: () => number;
      set: (v: number) => void;
      setNaN: () => void;
      setNegZero: () => void;
      runs: () => number;
      seen: () => number;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    export function start() {
      let n = $state(0);
      let runs = 0;
      let seen = -2;
      const destroy = $effect.root(() => {
        $effect(() => {
          seen = n;
          runs += 1;
        });
      });
      return {
        get: () => n,
        set: (v) => { n = v; },
        setNaN: () => { n = Number.NaN; },
        setNegZero: () => { n = -0; },
        runs: () => runs,
        seen: () => seen,
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    `fuzz-state-${seed}`
  );
  const { tick } = await loadSvelte();
  const s = api.start();
  let writes = 0;
  let flushes = 0;
  let pending = false;
  let justFlushed = false;
  let nanWrites = 0;
  let nanSeen = 0;
  let seenWrites = 0;
  let tickQueued = false;
  let pendingTick: Promise<void> | undefined;
  const snap = (): Snap => ({
    value: encodeValue(s.get()),
    pending,
    effectRuns: s.runs(),
    seen: s.runs() === 0 ? -2 : encodeValue(s.seen()),
    flushes,
    writes,
    justFlushed,
    nanWrites,
    nanSeen,
    seenWrites,
    tickQueued
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  const applyFlush = () => {
    s.flush();
    flushes += 1;
    pending = false;
    justFlushed = true;
    seenWrites = writes;
    nanSeen = nanWrites;
  };
  for (let i = 0; i < steps; i += 1) {
    if (writes >= 6 && flushes >= 6) break;
    const op = pick(rand, ['Write', 'WriteNaN', 'WriteNegZero', 'Flush', 'QueueTick', 'ResolveTick'] as const);
    if (op === 'Write' && writes < 6) {
      const next = Math.floor(rand() * 3);
      const prev = s.get();
      s.set(next);
      justFlushed = false;
      if (!(prev === next && !Number.isNaN(prev))) {
        writes += 1;
        pending = true;
      }
      trace.push(step('Write', snap()));
    } else if (op === 'WriteNaN' && writes < 6) {
      s.setNaN();
      writes += 1;
      nanWrites += 1;
      pending = true;
      justFlushed = false;
      trace.push(step('WriteNaN', snap()));
    } else if (op === 'WriteNegZero' && s.get() === 0) {
      s.setNegZero();
      justFlushed = false;
      trace.push(step('WriteNegZero', snap()));
    } else if (op === 'Flush' && flushes < 6) {
      applyFlush();
      trace.push(step('Flush', snap()));
    } else if (op === 'QueueTick' && !tickQueued) {
      pendingTick = tick();
      tickQueued = true;
      justFlushed = false;
      trace.push(step('QueueTick', snap()));
    } else if (op === 'ResolveTick' && tickQueued && flushes < 6) {
      await pendingTick;
      tickQueued = false;
      flushes += 1;
      pending = false;
      justFlushed = true;
      seenWrites = writes;
      nanSeen = nanWrites;
      trace.push(step('ResolveTick', snap()));
    }
  }
  s.destroy();
  return trace;
}

async function fuzzDerived(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      setSrc: (v: number) => void;
      setAlt: (v: number) => void;
      setUseAlt: (v: boolean) => void;
      get: () => number | 'err';
      runs: () => number;
      setA: () => void;
      getD: () => number;
      diamond: () => { b: number; c: number; d: number };
      setEq: () => void;
      getEq: () => number;
      eqRuns: () => { mid: number; out: number };
    };
  }>(
    `
    export function start() {
      let src = $state(1);
      let alt = $state(0);
      let useAlt = $state(false);
      let runs = 0;
      const d = $derived.by(() => {
        runs += 1;
        if (!useAlt && src < 0) throw new Error('neg');
        return useAlt ? alt : src * 2;
      });
      let a = $state(1);
      let runsB = 0, runsC = 0, runsD = 0;
      const b = $derived.by(() => { runsB += 1; return a + 1; });
      const c = $derived.by(() => { runsC += 1; return a + 2; });
      const sink = $derived.by(() => { runsD += 1; return b + c; });
      let eqA = $state(0);
      let midRuns = 0, outRuns = 0;
      const mid = $derived.by(() => { midRuns += 1; void eqA; return 1; });
      const out = $derived.by(() => { outRuns += 1; return mid; });
      return {
        setSrc: (v) => { src = v; },
        setAlt: (v) => { alt = v; },
        setUseAlt: (v) => { useAlt = v; },
        get: () => { try { return d; } catch { return 'err'; } },
        runs: () => runs,
        setA: () => { a = 1 - a; },
        getD: () => sink,
        diamond: () => ({ b: runsB, c: runsC, d: runsD }),
        setEq: () => { eqA = 1 - eqA; },
        getEq: () => out,
        eqRuns: () => ({ mid: midRuns, out: outRuns })
      };
    }
    `,
    `fuzz-derived-${seed}`
  );
  const d = api.start();
  let src = 1;
  let alt = 0;
  let useAlt = false;
  let trackAlt = false;
  let writes = 0;
  let status = 1;
  let read = false;
  let cached = -1;
  let failed = false;
  let a = 1;
  let aGen = 0;
  let b = 0;
  let c = 0;
  let sink = 0;
  let bGen = -1;
  let cGen = -1;
  let sinkGen = -1;
  let eqA = 0;
  let eqRead = false;
  const snap = (): Snap => ({
    src, runCount: d.runs(), cached, status, read, writes, failed, useAlt, alt, trackAlt,
    a, aGen, b, c, sink, bGen, cGen, sinkGen,
    bRun: d.diamond().b, cRun: d.diamond().c, sinkRun: d.diamond().d,
    eqA, eqMidRun: d.eqRuns().mid, eqOutRun: d.eqRuns().out, eqRead
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['WriteSrc', 'WriteThrow', 'WriteAlt', 'SetUseAlt', 'ReadDerived', 'WriteA', 'ReadSink', 'WriteEqA', 'ReadEq'] as const);
    if (op === 'WriteSrc' && writes < 4) {
      const next = Math.floor(rand() * 2);
      d.setSrc(next);
      if (next !== src) {
        src = next;
        writes += 1;
        if (!read) status = 1;
        else if (!trackAlt) status = 2;
      }
      trace.push(step('WriteSrc', snap()));
    } else if (op === 'WriteThrow' && writes < 4) {
      d.setSrc(-1);
      if (src !== -1) {
        src = -1;
        writes += 1;
        if (!read) status = 1;
        else if (!trackAlt) status = 2;
      }
      trace.push(step('WriteThrow', snap()));
    } else if (op === 'WriteAlt' && writes < 4) {
      const next = Math.floor(rand() * 2);
      d.setAlt(next);
      if (next !== alt) {
        alt = next;
        writes += 1;
        if (!read) status = 1;
        else if (trackAlt) status = 2;
      }
      trace.push(step('WriteAlt', snap()));
    } else if (op === 'SetUseAlt' && writes < 4) {
      const next = rand() < 0.5;
      d.setUseAlt(next);
      if (next !== useAlt) {
        useAlt = next;
        writes += 1;
        status = read ? 2 : 1;
      }
      trace.push(step('SetUseAlt', snap()));
    } else if (op === 'ReadDerived' && d.runs() < 4) {
      const value = d.get();
      if (status !== 0 || !read) {
        read = true;
        status = 0;
        if (value === 'err') {
          failed = true;
          cached = -1;
          trackAlt = false;
        } else {
          failed = false;
          cached = value;
          trackAlt = useAlt;
        }
      }
      trace.push(step('ReadDerived', snap()));
    } else if (op === 'WriteA' && aGen < 4) {
      d.setA();
      a = 1 - a;
      aGen += 1;
      trace.push(step('WriteA', snap()));
    } else if (op === 'ReadSink' && d.diamond().d < 4) {
      sink = d.getD();
      b = a + 1;
      c = a + 2;
      bGen = aGen;
      cGen = aGen;
      sinkGen = aGen;
      trace.push(step('ReadSink', snap()));
    } else if (op === 'WriteEqA') {
      d.setEq();
      eqA = 1 - eqA;
      trace.push(step('WriteEqA', snap()));
    } else if (op === 'ReadEq' && d.eqRuns().mid < 4) {
      d.getEq();
      eqRead = true;
      trace.push(step('ReadEq', snap()));
    }
  }
  return trace;
}

async function fuzzEffect(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      set: (v: number) => void;
      flush: () => void;
      destroy: () => void;
      saw: () => { tracking: boolean; untracked: boolean };
    };
  }>(
    `
    import { flushSync, untrack } from 'svelte';
    export function start() {
      let n = $state(0);
      let tracking = false;
      let untracked = false;
      const destroy = $effect.root(() => {
        $effect.pre(() => { void n; });
        $effect(() => {
          tracking = $effect.tracking();
          untrack(() => { untracked = $effect.tracking(); });
          void n;
        });
      });
      return {
        set: (v) => { n = v; },
        flush: () => flushSync(),
        destroy,
        saw: () => ({ tracking, untracked })
      };
    }
    `,
    `fuzz-effect-${seed}`
  );
  const e = api.start();
  let n = 0;
  let alive = true;
  let dirty = true;
  let preRuns = 1;
  let effectRuns = 0;
  let preCleans = 0;
  let effectCleans = 0;
  let lastN = -1;
  let order = 0;
  let sawTracking = false;
  const snap = (): Snap => ({
    n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
    sawTracking, sawUntracked: false
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps && alive; i += 1) {
    const op = pick(rand, ['Write', 'Flush', 'Destroy'] as const);
    if (op === 'Write') {
      const next = Math.floor(rand() * 3);
      if (next !== n) {
        e.set(next);
        n = next;
        dirty = true;
        trace.push(step('Write', snap()));
      }
    } else if (op === 'Flush' && dirty && effectRuns < 3) {
      e.flush();
      if (e.saw().untracked) throw new Error('untrack reported tracking');
      if (effectRuns === 0) effectRuns = 1;
      else {
        preCleans += 1;
        preRuns += 1;
        effectCleans += 1;
        effectRuns += 1;
      }
      dirty = false;
      lastN = n;
      order = 1;
      sawTracking = e.saw().tracking;
      trace.push(step('Flush', snap()));
    } else if (op === 'Destroy') {
      e.destroy();
      alive = false;
      dirty = false;
      preCleans += 1;
      if (effectRuns > 0) effectCleans += 1;
      trace.push(step('Destroy', snap()));
    }
  }
  if (alive) e.destroy();
  return trace;
}

async function fuzzUntrack(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      setTracked: (v: number) => void;
      setIgnored: (v: number) => void;
      flush: () => void;
      read: () => number;
      runs: () => number;
      dRuns: () => number;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync, untrack } from 'svelte';
    export function start() {
      let tracked = $state(0);
      let ignored = $state(0);
      let runs = 0;
      let dRuns = 0;
      const d = $derived.by(() => {
        dRuns += 1;
        return tracked + untrack(() => ignored);
      });
      const destroy = $effect.root(() => {
        $effect(() => {
          const t = tracked;
          const i = untrack(() => ignored);
          runs += 1;
          void t;
          void i;
        });
      });
      return {
        setTracked: (v) => { tracked = v; },
        setIgnored: (v) => { ignored = v; },
        flush: () => flushSync(),
        read: () => d,
        runs: () => runs,
        dRuns: () => dRuns,
        destroy
      };
    }
    `,
    `fuzz-untrack-${seed}`
  );
  const u = api.start();
  let tracked = 0;
  let ignored = 0;
  let runs = 0;
  let dirty = true;
  let lastT = -1;
  let lastI = -1;
  let read = false;
  let ignoredOnly = false;
  let cleanAtIgnored = false;
  let dRuns = 0;
  let dDirty = true;
  let dRead = false;
  let dLastT = -1;
  let dLastI = -1;
  const snap = (): Snap => ({
    tracked, ignored, runs, dirty, lastT, lastI, read, ignoredOnly, cleanAtIgnored,
    dRuns, dDirty, dRead, dLastT, dLastI
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['WriteTracked', 'WriteIgnored', 'Flush', 'ReadDerived'] as const);
    if (op === 'WriteTracked') {
      const next = Math.floor(rand() * 3);
      if (next !== tracked) {
        u.setTracked(next);
        tracked = next;
        dirty = true;
        dDirty = true;
        ignoredOnly = false;
        cleanAtIgnored = false;
        trace.push(step('WriteTracked', snap()));
      }
    } else if (op === 'WriteIgnored') {
      const next = Math.floor(rand() * 3);
      u.setIgnored(next);
      ignored = next;
      ignoredOnly = true;
      cleanAtIgnored = !dirty;
      trace.push(step('WriteIgnored', snap()));
    } else if (op === 'Flush' && dirty && runs < 3) {
      u.flush();
      runs = u.runs();
      lastT = tracked;
      lastI = ignored;
      dirty = false;
      read = true;
      ignoredOnly = false;
      cleanAtIgnored = false;
      trace.push(step('Flush', snap()));
    } else if (op === 'ReadDerived' && dRuns < 3) {
      u.read();
      if (dDirty || !dRead) {
        dRuns = u.dRuns();
        dLastT = tracked;
        dLastI = ignored;
        dDirty = false;
        dRead = true;
      }
      trace.push(step('ReadDerived', snap()));
    }
  }
  u.destroy();
  return trace;
}

async function fuzzSubscriber(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const api = await loadClientModule<{
    start: () => {
      readUntracked: () => void;
      add: () => void;
      drop: () => void;
      bump: () => void;
      flush: () => void;
      reenter: () => void;
      counts: () => { starts: number; stops: number; runs: number };
    };
  }>(
    `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export function start() {
      let starts = 0;
      let stops = 0;
      let runs = 0;
      let updateNow = () => {};
      const subscribe = createSubscriber((update) => {
        starts += 1;
        updateNow = update;
        subscribe();
        return () => { stops += 1; };
      });
      const box = { get current() { subscribe(); return 0; } };
      const readers = [];
      return {
        readUntracked: () => { subscribe(); },
        add: () => {
          readers.push($effect.root(() => { $effect(() => { runs += 1; void box.current; }); }));
          flushSync();
        },
        drop: () => { const destroy = readers.pop(); if (destroy) destroy(); },
        bump: () => { updateNow(); },
        flush: () => flushSync(),
        reenter: () => { subscribe(); },
        counts: () => ({ starts, stops, runs })
      };
    }
    `,
    `fuzz-sub-${seed}`
  );
  const s = api.start();
  let readers = 0;
  let starts = 0;
  let stops = 0;
  let pendingStop = false;
  let value = 0;
  let runs = 0;
  let dirty = false;
  let started = false;
  let untracked = false;
  let reentered = false;
  const snap = (): Snap => ({
    readers, starts, stops, pendingStop, value, runs, dirty, started, untracked, reentered
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['UntrackedRead', 'AddReader', 'DropReader', 'Microtask', 'Update', 'Flush', 'ReenterSubscribe'] as const);
    if (op === 'UntrackedRead') {
      s.readUntracked();
      untracked = true;
      trace.push(step('UntrackedRead', snap()));
    } else if (op === 'AddReader' && readers < 2 && runs < 3 && !pendingStop) {
      s.add();
      readers += 1;
      started = true;
      starts = s.counts().starts;
      runs = s.counts().runs;
      dirty = false;
      pendingStop = false;
      trace.push(step('AddReader', snap()));
    } else if (op === 'DropReader' && readers > 0) {
      s.drop();
      readers -= 1;
      pendingStop = readers === 0;
      if (readers === 0) dirty = false;
      trace.push(step('DropReader', snap()));
    } else if (op === 'Microtask' && pendingStop && readers === 0) {
      await microtask();
      pendingStop = false;
      stops = s.counts().stops;
      started = false;
      dirty = false;
      trace.push(step('Microtask', snap()));
    } else if (op === 'Update' && started && !pendingStop && readers > 0 && value < 3) {
      s.bump();
      value += 1;
      dirty = true;
      trace.push(step('Update', snap()));
    } else if (op === 'Flush' && pendingStop && readers === 0) {
      s.flush();
      pendingStop = false;
      stops = s.counts().stops;
      started = false;
      dirty = false;
      trace.push(step('Flush', snap()));
    } else if (op === 'Flush' && dirty && runs < 3) {
      s.flush();
      dirty = false;
      runs = s.counts().runs;
      trace.push(step('Flush', snap()));
    } else if (op === 'ReenterSubscribe' && started) {
      s.reenter();
      reentered = true;
      starts = s.counts().starts;
      trace.push(step('ReenterSubscribe', snap()));
    }
  }
  while (readers > 0) {
    s.drop();
    readers -= 1;
  }
  await microtask();
  return trace;
}

async function fuzzOnMount(seed: number, steps: number): Promise<TraceObservation[]> {
  await ensureDom();
  const rand = rng(seed);
  const api = await loadClientComponent<{ default: unknown }>(
    `
    <script>
      import { onMount } from 'svelte';
      let { log, asyncCleanup } = $props();
      onMount(() => {
        log.push('mount');
        const cleanup = () => log.push('clean');
        if (asyncCleanup) return Promise.resolve(cleanup);
        return cleanup;
      });
    </script>
    <div></div>
    `,
    `fuzz-mount-${seed}`
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  let mounted = false;
  let runs = 0;
  let cleans = 0;
  let asyncFn = false;
  let kept = false;
  let asyncSkips = 0;
  let instance: unknown;
  const snap = (): Snap => ({ mounted, runs, cleans, asyncFn, kept, asyncSkips });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['Mount', 'MountAsync', 'Unmount'] as const);
    if ((op === 'Mount' || op === 'MountAsync') && !mounted && runs < 2) {
      const log: string[] = [];
      const target = document.createElement('div');
      document.body.appendChild(target);
      instance = mount(api.default as never, { target, props: { log, asyncCleanup: op === 'MountAsync' } });
      flushSync();
      mounted = true;
      runs += 1;
      asyncFn = op === 'MountAsync';
      kept = op === 'Mount';
      trace.push(step(op, snap()));
    } else if (op === 'Unmount' && mounted) {
      unmount(instance as never);
      flushSync();
      mounted = false;
      if (kept) cleans += 1;
      else asyncSkips += 1;
      kept = false;
      trace.push(step('Unmount', snap()));
    }
  }
  if (mounted) unmount(instance as never);
  return trace;
}

const runners: Record<string, (seed: number, steps: number) => Promise<TraceObservation[]>> = {
  state: fuzzState,
  derived: fuzzDerived,
  effect: fuzzEffect,
  untrack: fuzzUntrack,
  'create-subscriber': fuzzSubscriber,
  'on-mount': fuzzOnMount,
  'state-raw': fuzzStateRaw,
  props: fuzzProps,
  'on-destroy': fuzzOnDestroy,
  context: fuzzContext,
  attach: fuzzAttach,
  'stale-async-write': fuzzStaleAsyncWrite,
  'reactive-builtins': fuzzReactiveBuiltins,
  'module-state': fuzzModuleState,
  ssr: fuzzSsr,
  'kit-load': fuzzKitLoad,
  'kit-ssr-isolation': fuzzKitSsrIsolation,
  'kit-navigate': fuzzKitNavigate,
  'kit-forms': fuzzKitForms,
  'kit-control-flow': fuzzKitControlFlow
};

export async function fuzzFamily(familyId: string, seed: number, steps = 10): Promise<FuzzResult> {
  const run = runners[familyId];
  if (run === undefined) throw new Error(`no fuzzer for ${familyId}`);
  const trace = await run(seed, steps);
  const verdict = conformFamily(loadFamily(familyId), trace);
  return { family: familyId, seed, ops: Math.max(0, trace.length - 1), traces: 1, verdict, trace };
}

export async function fuzzFamilies(seeds: number[], steps = 10): Promise<FuzzResult[]> {
  const out: FuzzResult[] = [];
  for (const family of Object.keys(runners)) {
    for (const seed of seeds) {
      out.push(await fuzzFamily(family, seed, steps));
    }
  }
  return out;
}
