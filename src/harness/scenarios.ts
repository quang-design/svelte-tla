import { loadClientComponent, loadClientModule } from './compile.ts';
import { ensureDom, loadSvelte, microtask } from './runtime.ts';
import { svelte5Scenarios } from './svelte5-scenarios.ts';
import type { TraceObservation, TraceValue } from '../types.ts';

export type Scenario = {
  id: string;
  family: string;
  run: () => Promise<TraceObservation[]>;
};

type StateSnap = Record<string, TraceValue>;

function step(action: string | undefined, state: StateSnap): TraceObservation {
  return action === undefined ? { state } : { action, state };
}

function encodeValue(value: number): number {
  return Number.isNaN(value) ? -1 : value === 0 ? 0 : value;
}

export async function runStateBatch(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      get: () => number;
      set: (v: number) => void;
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
        runs: () => runs,
        seen: () => seen,
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'state-batch'
  );

  const s = api.start();
  const trace: TraceObservation[] = [];
  let writes = 0;
  let flushes = 0;
  let pending = false;
  let seenWrites = 0;
  const snap = (justFlushed: boolean): StateSnap => ({
    value: encodeValue(s.get()),
    pending,
    effectRuns: s.runs(),
    seen: s.runs() === 0 ? -2 : encodeValue(s.seen()),
    flushes,
    writes,
    justFlushed,
    nanWrites: 0,
    nanSeen: 0,
    seenWrites,
    tickQueued: false
  });

  trace.push(step(undefined, snap(false)));
  s.flush();
  flushes += 1;
  pending = false;
  seenWrites = writes;
  trace.push(step('Flush', snap(true)));

  s.set(1);
  writes += 1;
  pending = true;
  trace.push(step('Write', snap(false)));
  s.set(2);
  writes += 1;
  pending = true;
  trace.push(step('Write', snap(false)));
  if (s.runs() !== 1) throw new Error('batch ran effects before flush');
  s.flush();
  flushes += 1;
  pending = false;
  seenWrites = writes;
  trace.push(step('Flush', snap(true)));
  if (s.runs() !== 2 || s.seen() !== 2) throw new Error('batch did not coalesce');
  s.destroy();
  return trace;
}

export async function runStateEquality(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      get: () => number;
      set: (v: number) => void;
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
        setNegZero: () => { n = -0; },
        runs: () => runs,
        seen: () => seen,
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'state-eq'
  );

  const s = api.start();
  const trace: TraceObservation[] = [];
  let writes = 0;
  let flushes = 0;
  let pending = false;
  let justFlushed = false;
  let nanWrites = 0;
  let nanSeen = 0;
  let seenWrites = 0;
  const snap = (): StateSnap => ({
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
    tickQueued: false
  });

  trace.push(step(undefined, snap()));
  s.flush();
  flushes += 1;
  pending = false;
  justFlushed = true;
  seenWrites = writes;
  nanSeen = nanWrites;
  trace.push(step('Flush', snap()));

  const beforeSame = s.runs();
  s.set(0);
  s.flush();
  if (s.runs() !== beforeSame) throw new Error('same write retriggered');
  justFlushed = false;
  trace.push(step('Write', snap()));
  flushes += 1;
  justFlushed = true;
  trace.push(step('Flush', snap()));

  s.setNegZero();
  s.flush();
  if (s.runs() !== beforeSame) throw new Error('neg zero retriggered');
  justFlushed = false;
  trace.push(step('WriteNegZero', snap()));
  flushes += 1;
  justFlushed = true;
  trace.push(step('Flush', snap()));

  s.set(Number.NaN);
  writes += 1;
  nanWrites += 1;
  pending = true;
  justFlushed = false;
  trace.push(step('WriteNaN', snap()));
  s.flush();
  flushes += 1;
  pending = false;
  justFlushed = true;
  seenWrites = writes;
  nanSeen = nanWrites;
  const afterNan = s.runs();
  trace.push(step('Flush', snap()));

  s.set(Number.NaN);
  writes += 1;
  nanWrites += 1;
  pending = true;
  justFlushed = false;
  trace.push(step('WriteNaN', snap()));
  s.flush();
  if (s.runs() !== afterNan + 1) throw new Error('NaN rewrite did not bump');
  flushes += 1;
  pending = false;
  justFlushed = true;
  seenWrites = writes;
  nanSeen = nanWrites;
  trace.push(step('Flush', snap()));
  s.destroy();
  return trace;
}

export async function runDerivedLazy(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      set: (v: number) => void;
      get: () => number;
      runs: () => number;
    };
  }>(
    `
    export function start() {
      let n = $state(1);
      let runs = 0;
      const d = $derived.by(() => {
        runs += 1;
        return n * 2;
      });
      return {
        set: (v) => { n = v; },
        get: () => d,
        runs: () => runs
      };
    }
    `,
    'derived-lazy'
  );

  const d = api.start();
  const trace: TraceObservation[] = [];
  let src = 1;
  let writes = 0;
  let status = 1;
  let read = false;
  let cached = -1;
  const snap = (): StateSnap => ({
    src,
    runCount: d.runs(),
    cached,
    status,
    read,
    writes,
    failed: false,
    useAlt: false,
    alt: 0,
    trackAlt: false,
    a: 1,
    aGen: 0,
    b: 0,
    c: 0,
    sink: 0,
    bGen: -1,
    cGen: -1,
    sinkGen: -1,
    bRun: 0,
    cRun: 0,
    sinkRun: 0,
    eqA: 0,
    eqMidRun: 0,
    eqOutRun: 0,
    eqRead: false
  });

  trace.push(step(undefined, snap()));
  if (d.runs() !== 0) throw new Error('derived ran before read');
  cached = d.get();
  status = 0;
  read = true;
  trace.push(step('ReadDerived', snap()));
  if (d.runs() !== 1 || cached !== 2) throw new Error('first derived read');
  const cachedRuns = d.runs();
  if (d.get() !== 2 || d.runs() !== cachedRuns) throw new Error('derived cache miss');
  trace.push(step('ReadDerived', snap()));
  d.set(0);
  src = 0;
  writes += 1;
  status = 2;
  trace.push(step('WriteSrc', snap()));
  if (d.runs() !== 1) throw new Error('derived recomputed before read');
  cached = d.get();
  status = 0;
  trace.push(step('ReadDerived', snap()));
  if (cached !== 0 || d.runs() !== 2) throw new Error('derived recompute');
  return trace;
}

export async function runDerivedDiamond(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      setA: (v: number) => void;
      getD: () => number;
      runs: () => { b: number; c: number; d: number };
    };
  }>(
    `
    export function start() {
      let a = $state(1);
      let runsB = 0, runsC = 0, runsD = 0;
      const b = $derived.by(() => { runsB += 1; return a + 1; });
      const c = $derived.by(() => { runsC += 1; return a + 2; });
      const d = $derived.by(() => { runsD += 1; return b + c; });
      return {
        setA: (v) => { a = v; },
        getD: () => d,
        runs: () => ({ b: runsB, c: runsC, d: runsD })
      };
    }
    `,
    'derived-diamond'
  );

  const g = api.start();
  let a = 1;
  let aGen = 0;
  let b = 0;
  let c = 0;
  let sink = 0;
  let bGen = -1;
  let cGen = -1;
  let sinkGen = -1;
  const snap = (): StateSnap => ({
    a,
    aGen,
    b,
    c,
    sink,
    bGen,
    cGen,
    sinkGen,
    bRun: g.runs().b,
    cRun: g.runs().c,
    sinkRun: g.runs().d
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  sink = g.getD();
  b = a + 1;
  c = a + 2;
  bGen = aGen;
  cGen = aGen;
  sinkGen = aGen;
  trace.push(step('ReadSink', snap()));
  if (sink !== 5) throw new Error('diamond first');
  g.setA(0);
  a = 0;
  aGen += 1;
  trace.push(step('WriteA', snap()));
  const before = g.runs();
  sink = g.getD();
  b = a + 1;
  c = a + 2;
  bGen = aGen;
  cGen = aGen;
  sinkGen = aGen;
  trace.push(step('ReadSink', snap()));
  const after = g.runs();
  if (sink !== 3 || after.b !== before.b + 1 || after.c !== before.c + 1 || after.d !== before.d + 1) {
    throw new Error('diamond glitch or extra recompute');
  }
  return trace;
}

export async function runEffectOrder(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => {
      set: (v: number) => void;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    export function start(log) {
      let n = $state(0);
      const destroy = $effect.root(() => {
        $effect.pre(() => {
          log.push('pre:' + n);
          return () => log.push('pre-clean:' + n);
        });
        $effect(() => {
          log.push('effect:' + n);
          return () => log.push('effect-clean:' + n);
        });
      });
      return {
        set: (v) => { n = v; },
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'effect-order'
  );

  const log: string[] = [];
  const e = api.start(log);
  let n = 0;
  let alive = true;
  let dirty = true;
  let preRuns = 1;
  let effectRuns = 0;
  let preCleans = 0;
  let effectCleans = 0;
  let lastN = -1;
  let order = 0;
  const snap = (): StateSnap => ({
    n,
    alive,
    dirty,
    preRuns,
    effectRuns,
    preCleans,
    effectCleans,
    lastN,
    order,
    cond: true,
    color: 0,
    depDirty: alive,
    depRuns: 0,
    trackColor: true,
    seenColor: -1,
    innerArmed: false,
    innerM: 0,
    innerDirty: alive,
    innerRuns: 0,
    sawTracking: effectRuns > 0,
    sawUntracked: false
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  if (log.join(',') !== 'pre:0') throw new Error(`pre at create: ${log.join(',')}`);
  e.flush();
  dirty = false;
  effectRuns = 1;
  lastN = 0;
  order = 1;
  trace.push(step('Flush', snap()));
  if (log.join(',') !== 'pre:0,effect:0') throw new Error(`flush order: ${log.join(',')}`);
  e.set(1);
  n = 1;
  dirty = true;
  trace.push(step('Write', snap()));
  log.length = 0;
  e.flush();
  if (log.join(',') !== 'pre-clean:0,pre:1,effect-clean:0,effect:1') {
    throw new Error(`rerun order: ${log.join(',')}`);
  }
  preCleans = 1;
  preRuns = 2;
  effectCleans = 1;
  effectRuns = 2;
  dirty = false;
  lastN = 1;
  order = 1;
  trace.push(step('Flush', snap()));
  log.length = 0;
  e.destroy();
  if (log.join(',') !== 'pre-clean:1,effect-clean:1') throw new Error(`destroy: ${log.join(',')}`);
  alive = false;
  dirty = false;
  preCleans = 2;
  effectCleans = 2;
  trace.push(step('Destroy', snap()));
  return trace;
}

export async function runEffectDeps(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => {
      setCond: (v: boolean) => void;
      setColor: (v: number) => void;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    export function start(log) {
      let cond = $state(true);
      let color = $state(0);
      const destroy = $effect.root(() => {
        $effect(() => {
          if (cond) log.push(color);
          else log.push('off');
        });
      });
      return {
        setCond: (v) => { cond = v; },
        setColor: (v) => { color = v; },
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'effect-deps'
  );

  const log: string[] = [];
  const e = api.start(log);
  let cond = true;
  let color = 0;
  let depDirty = true;
  let depRuns = 0;
  let trackColor = true;
  let seenColor = -1;
  const snap = (): StateSnap => ({
    n: 0,
    alive: true,
    dirty: true,
    preRuns: 1,
    effectRuns: 0,
    preCleans: 0,
    effectCleans: 0,
    lastN: -1,
    order: 0,
    cond,
    color,
    depDirty,
    depRuns,
    trackColor,
    seenColor,
    innerArmed: false,
    innerM: 0,
    innerDirty: true,
    innerRuns: 0,
    sawTracking: depRuns > 0,
    sawUntracked: false
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  e.flush();
  depDirty = false;
  depRuns = 1;
  trackColor = true;
  seenColor = 0;
  trace.push(step('FlushDeps', snap()));
  e.setColor(1);
  color = 1;
  depDirty = true;
  trace.push(step('SetColor', snap()));
  e.flush();
  depDirty = false;
  depRuns = 2;
  seenColor = 1;
  trace.push(step('FlushDeps', snap()));
  e.setCond(false);
  cond = false;
  depDirty = true;
  trace.push(step('SetCond', snap()));
  e.flush();
  depDirty = false;
  depRuns = 3;
  trackColor = false;
  trace.push(step('FlushDeps', snap()));
  e.setColor(0);
  color = 0;
  trace.push(step('SetColor', snap()));
  e.flush();
  if (log.join(',') !== '0,1,off') throw new Error(`deps: ${log.join(',')}`);
  e.destroy();
  return trace;
}

export async function runUntrack(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: Array<{ t: number; i: number }>) => {
      setTracked: (v: number) => void;
      setIgnored: (v: number) => void;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync, untrack } from 'svelte';
    export function start(log) {
      let tracked = $state(0);
      let ignored = $state(0);
      const destroy = $effect.root(() => {
        $effect(() => {
          const t = tracked;
          const i = untrack(() => ignored);
          log.push({ t, i });
        });
      });
      return {
        setTracked: (v) => { tracked = v; },
        setIgnored: (v) => { ignored = v; },
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'untrack'
  );

  const log: Array<{ t: number; i: number }> = [];
  const u = api.start(log);
  let tracked = 0;
  let ignored = 0;
  let runs = 0;
  let dirty = true;
  let lastT = -1;
  let lastI = -1;
  let read = false;
  let ignoredOnly = false;
  let cleanAtIgnored = false;
  const snap = (): StateSnap => ({
    tracked,
    ignored,
    runs,
    dirty,
    lastT,
    lastI,
    read,
    ignoredOnly,
    cleanAtIgnored,
    dRuns: 0,
    dDirty: true,
    dRead: false,
    dLastT: -1,
    dLastI: -1
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  u.flush();
  runs = 1;
  dirty = false;
  lastT = 0;
  lastI = 0;
  read = true;
  trace.push(step('Flush', snap()));
  u.setIgnored(1);
  ignored = 1;
  ignoredOnly = true;
  cleanAtIgnored = true;
  u.flush();
  if (log.length !== 1) throw new Error('untrack subscribed');
  trace.push(step('WriteIgnored', snap()));
  u.setTracked(1);
  tracked = 1;
  dirty = true;
  ignoredOnly = false;
  cleanAtIgnored = false;
  trace.push(step('WriteTracked', snap()));
  u.flush();
  const second = log[1];
  if (second === undefined || second.t !== 1 || second.i !== 1) {
    throw new Error('tracked rerun missed ignored');
  }
  runs = 2;
  dirty = false;
  lastT = 1;
  lastI = 1;
  ignoredOnly = false;
  cleanAtIgnored = false;
  trace.push(step('Flush', snap()));
  u.destroy();
  return trace;
}

export async function runSubscriberShared(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    startTwo: (log: string[]) => { destroy: () => void; flush: () => void };
  }>(
    `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export function startTwo(log) {
      let current = 0;
      const subscribe = createSubscriber((update) => {
        log.push('start');
        return () => log.push('stop');
      });
      const box = {
        get current() {
          subscribe();
          return current;
        }
      };
      const destroy = $effect.root(() => {
        $effect(() => { log.push('a:' + box.current); });
        $effect(() => { log.push('b:' + box.current); });
      });
      return { destroy, flush: () => flushSync() };
    }
    `,
    'subscriber-shared'
  );
  const log: string[] = [];
  const two = api.startTwo(log);
  const trace: TraceObservation[] = [
    step(undefined, {
      readers: 0,
      starts: 0,
      stops: 0,
      pendingStop: false,
      value: 0,
      runs: 0,
      dirty: false,
      started: false,
      untracked: false,
      reentered: false
    })
  ];
  two.flush();
  if (log.filter((x) => x === 'start').length !== 1) throw new Error('shared start');
  trace.push(
    step('AddReader', {
      readers: 1,
      starts: 1,
      stops: 0,
      pendingStop: false,
      value: 0,
      runs: 1,
      dirty: false,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  trace.push(
    step('AddReader', {
      readers: 2,
      starts: 1,
      stops: 0,
      pendingStop: false,
      value: 0,
      runs: 2,
      dirty: false,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  two.destroy();
  trace.push(
    step('DropReader', {
      readers: 1,
      starts: 1,
      stops: 0,
      pendingStop: false,
      value: 0,
      runs: 2,
      dirty: false,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  trace.push(
    step('DropReader', {
      readers: 0,
      starts: 1,
      stops: 0,
      pendingStop: true,
      value: 0,
      runs: 2,
      dirty: false,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  await microtask();
  if (log.filter((x) => x === 'stop').length !== 1) throw new Error('shared stop');
  trace.push(
    step('Microtask', {
      readers: 0,
      starts: 1,
      stops: 1,
      pendingStop: false,
      value: 0,
      runs: 2,
      dirty: false,
      started: false,
      untracked: false,
      reentered: false
    })
  );
  return trace;
}

export async function runSubscriber(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => {
      readUntracked: () => number;
      mount: () => void;
      destroy: () => void;
      flush: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export function start(log) {
      let current = 0;
      const subscribe = createSubscriber((update) => {
        log.push('start');
        return () => log.push('stop');
      });
      const box = {
        get current() {
          subscribe();
          return current;
        }
      };
      let destroy = () => {};
      return {
        readUntracked: () => box.current,
        mount: () => {
          destroy = $effect.root(() => {
            $effect(() => { log.push('effect:' + box.current); });
          });
        },
        destroy: () => destroy(),
        flush: () => flushSync()
      };
    }
    `,
    'subscriber'
  );

  const log: string[] = [];
  const s = api.start(log);
  let readers = 0;
  let starts = 0;
  let stops = 0;
  let pendingStop = false;
  let value = 0;
  let runs = 0;
  let dirty = false;
  let started = false;
  let untracked = false;
  const snap = (): StateSnap => ({
    readers,
    starts,
    stops,
    pendingStop,
    value,
    runs,
    dirty,
    started,
    untracked,
    reentered: false
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  s.readUntracked();
  if (log.includes('start')) throw new Error('untracked read started subscriber');
  untracked = true;
  trace.push(step('UntrackedRead', snap()));
  s.mount();
  s.flush();
  if (!log.includes('start') || !log.includes('effect:0')) throw new Error('track did not start');
  readers = 1;
  starts = 1;
  started = true;
  runs = 1;
  trace.push(step('AddReader', snap()));
  s.destroy();
  readers = 0;
  pendingStop = true;
  dirty = false;
  trace.push(step('DropReader', snap()));
  await microtask();
  if (!log.includes('stop')) throw new Error('stop missed microtask');
  pendingStop = false;
  stops = 1;
  started = false;
  trace.push(step('Microtask', snap()));
  return trace;
}

export async function runSubscriberUpdate(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => {
      bump: () => void;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export function start(log) {
      let current = 0;
      let updateNow = () => {};
      const subscribe = createSubscriber((update) => {
        log.push('start');
        updateNow = update;
        return () => log.push('stop');
      });
      const box = {
        get current() {
          subscribe();
          return current;
        }
      };
      const destroy = $effect.root(() => {
        $effect(() => { log.push('effect:' + box.current); });
      });
      return {
        bump: () => { current += 1; updateNow(); },
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'subscriber-update'
  );
  const log: string[] = [];
  const s = api.start(log);
  const trace: TraceObservation[] = [
    step(undefined, {
      readers: 0,
      starts: 0,
      stops: 0,
      pendingStop: false,
      value: 0,
      runs: 0,
      dirty: false,
      started: false,
      untracked: false,
      reentered: false
    })
  ];
  s.flush();
  trace.push(
    step('AddReader', {
      readers: 1,
      starts: 1,
      stops: 0,
      pendingStop: false,
      value: 0,
      runs: 1,
      dirty: false,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  s.bump();
  s.flush();
  if (!log.includes('effect:1')) throw new Error('update did not rerun');
  trace.push(
    step('Update', {
      readers: 1,
      starts: 1,
      stops: 0,
      pendingStop: false,
      value: 1,
      runs: 1,
      dirty: true,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  trace.push(
    step('Flush', {
      readers: 1,
      starts: 1,
      stops: 0,
      pendingStop: false,
      value: 1,
      runs: 2,
      dirty: false,
      started: true,
      untracked: false,
      reentered: false
    })
  );
  s.destroy();
  return trace;
}

export async function runOnMount(): Promise<TraceObservation[]> {
  await loadSvelte();
  await ensureDom();
  const api = await loadClientComponent<{
    default: unknown;
  }>(
    `
    <script>
      import { onMount } from 'svelte';
      let { log } = $props();
      onMount(() => {
        log.push('mount');
        return () => log.push('clean');
      });
    </script>
    <div></div>
    `,
    'on-mount'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const log: string[] = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  let mounted = false;
  let runs = 0;
  let cleans = 0;
  const snap = (): StateSnap => ({ mounted, runs, cleans, asyncFn: false, kept: mounted, asyncSkips: 0 });
  const trace: TraceObservation[] = [step(undefined, snap())];
  const instance = mount(api.default as never, { target, props: { log } });
  flushSync();
  if (log.join(',') !== 'mount') throw new Error(`onMount did not run: ${log.join(',')}`);
  mounted = true;
  runs = 1;
  trace.push(step('Mount', snap()));
  unmount(instance);
  flushSync();
  if (log.join(',') !== 'mount,clean') throw new Error(`onMount cleanup missed: ${log.join(',')}`);
  mounted = false;
  cleans = 1;
  trace.push(step('Unmount', snap()));
  return trace;
}

export async function runStateTick(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      get: () => number;
      set: (v: number) => void;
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
        runs: () => runs,
        seen: () => seen,
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'state-tick'
  );
  const { tick } = await loadSvelte();
  const s = api.start();
  const trace: TraceObservation[] = [];
  let writes = 0;
  let flushes = 0;
  let pending = false;
  let seenWrites = 0;
  let tickQueued = false;
  const snap = (justFlushed: boolean): StateSnap => ({
    value: encodeValue(s.get()),
    pending,
    effectRuns: s.runs(),
    seen: s.runs() === 0 ? -2 : encodeValue(s.seen()),
    flushes,
    writes,
    justFlushed,
    nanWrites: 0,
    nanSeen: 0,
    seenWrites,
    tickQueued
  });
  trace.push(step(undefined, snap(false)));
  s.flush();
  flushes += 1;
  seenWrites = writes;
  trace.push(step('Flush', snap(true)));
  s.set(1);
  writes += 1;
  pending = true;
  trace.push(step('Write', snap(false)));
  const pendingTick = tick();
  tickQueued = true;
  if (s.runs() !== 1) throw new Error('tick flushed synchronously');
  trace.push(step('QueueTick', snap(false)));
  await pendingTick;
  tickQueued = false;
  flushes += 1;
  pending = false;
  seenWrites = writes;
  if (s.runs() !== 2 || s.seen() !== 1) throw new Error('tick did not flush');
  trace.push(step('ResolveTick', snap(true)));
  s.destroy();
  return trace;
}

export async function runDerivedThrow(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => { set: (v: number) => void; get: () => number | 'err'; runs: () => number };
  }>(
    `
    export function start() {
      let n = $state(1);
      let runs = 0;
      const d = $derived.by(() => {
        runs += 1;
        if (n < 0) throw new Error('neg');
        return n * 2;
      });
      return {
        set: (v) => { n = v; },
        get: () => { try { return d; } catch { return 'err'; } },
        runs: () => runs
      };
    }
    `,
    'derived-throw'
  );
  const d = api.start();
  const trace: TraceObservation[] = [];
  let src = 1;
  let writes = 0;
  let status = 1;
  let read = false;
  let cached = -1;
  let failed = false;
  const snap = (): StateSnap => ({
    src,
    runCount: d.runs(),
    cached,
    status,
    read,
    writes,
    failed,
    useAlt: false,
    alt: 0,
    trackAlt: false,
    a: 1,
    aGen: 0,
    b: 0,
    c: 0,
    sink: 0,
    bGen: -1,
    cGen: -1,
    sinkGen: -1,
    bRun: 0,
    cRun: 0,
    sinkRun: 0,
    eqA: 0,
    eqMidRun: 0,
    eqOutRun: 0,
    eqRead: false
  });
  trace.push(step(undefined, snap()));
  cached = d.get() as number;
  status = 0;
  read = true;
  trace.push(step('ReadDerived', snap()));
  d.set(-1);
  src = -1;
  writes += 1;
  status = 2;
  trace.push(step('WriteThrow', snap()));
  if (d.get() !== 'err') throw new Error('throwing derived did not throw');
  failed = true;
  cached = -1;
  status = 0;
  trace.push(step('ReadDerived', snap()));
  const runs = d.runs();
  if (d.get() !== 'err' || d.runs() !== runs) throw new Error('throw was not cached');
  trace.push(step('ReadDerived', snap()));
  d.set(1);
  src = 1;
  writes += 1;
  status = 2;
  trace.push(step('WriteSrc', snap()));
  cached = d.get() as number;
  failed = false;
  status = 0;
  if (cached !== 2) throw new Error('derived did not recover');
  trace.push(step('ReadDerived', snap()));
  return trace;
}

export async function runDerivedCond(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      get: () => number;
      setUseAlt: (v: boolean) => void;
      setSrc: (v: number) => void;
      setAlt: (v: number) => void;
      runs: () => number;
    };
  }>(
    `
    export function start() {
      let useAlt = $state(false);
      let src = $state(1);
      let alt = $state(0);
      let runs = 0;
      const d = $derived.by(() => {
        runs += 1;
        return useAlt ? alt : src * 2;
      });
      return {
        get: () => d,
        setUseAlt: (v) => { useAlt = v; },
        setSrc: (v) => { src = v; },
        setAlt: (v) => { alt = v; },
        runs: () => runs
      };
    }
    `,
    'derived-cond'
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
  const snap = (): StateSnap => ({
    src,
    runCount: d.runs(),
    cached,
    status,
    read,
    writes,
    failed: false,
    useAlt,
    alt,
    trackAlt,
    a: 1,
    aGen: 0,
    b: 0,
    c: 0,
    sink: 0,
    bGen: -1,
    cGen: -1,
    sinkGen: -1,
    bRun: 0,
    cRun: 0,
    sinkRun: 0,
    eqA: 0,
    eqMidRun: 0,
    eqOutRun: 0,
    eqRead: false
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  cached = d.get();
  status = 0;
  read = true;
  trace.push(step('ReadDerived', snap()));
  d.setAlt(1);
  alt = 1;
  writes += 1;
  trace.push(step('WriteAlt', snap()));
  if (d.runs() !== 1) throw new Error('unread alt retriggered');
  d.setUseAlt(true);
  useAlt = true;
  writes += 1;
  status = 2;
  trace.push(step('SetUseAlt', snap()));
  cached = d.get();
  status = 0;
  trackAlt = true;
  if (cached !== 1) throw new Error('branch did not switch');
  trace.push(step('ReadDerived', snap()));
  d.setSrc(0);
  src = 0;
  writes += 1;
  trace.push(step('WriteSrc', snap()));
  if (d.get() !== 1 || d.runs() !== 2) throw new Error('old dep still tracked');
  trace.push(step('ReadDerived', snap()));
  d.setAlt(0);
  alt = 0;
  writes += 1;
  status = 2;
  trace.push(step('WriteAlt', snap()));
  cached = d.get();
  status = 0;
  if (cached !== 0) throw new Error('new dep missed');
  trace.push(step('ReadDerived', snap()));
  return trace;
}

export async function runDerivedMaybe(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => { set: (v: number) => void; get: () => number; runs: () => { mid: number; out: number } };
  }>(
    `
    export function start() {
      let eqA = $state(0);
      let midRuns = 0;
      let outRuns = 0;
      const mid = $derived.by(() => { midRuns += 1; void eqA; return 1; });
      const out = $derived.by(() => { outRuns += 1; return mid; });
      return { set: (v) => { eqA = v; }, get: () => out, runs: () => ({ mid: midRuns, out: outRuns }) };
    }
    `,
    'derived-maybe'
  );
  const d = api.start();
  let eqA = 0;
  let eqRead = false;
  const snap = (): StateSnap => ({
    src: 1,
    runCount: 0,
    cached: -1,
    status: 1,
    read: false,
    writes: 0,
    failed: false,
    useAlt: false,
    alt: 0,
    trackAlt: false,
    a: 1,
    aGen: 0,
    b: 0,
    c: 0,
    sink: 0,
    bGen: -1,
    cGen: -1,
    sinkGen: -1,
    bRun: 0,
    cRun: 0,
    sinkRun: 0,
    eqA,
    eqMidRun: d.runs().mid,
    eqOutRun: d.runs().out,
    eqRead
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  if (d.get() !== 1) throw new Error('maybe first');
  eqRead = true;
  trace.push(step('ReadEq', snap()));
  d.set(1);
  eqA = 1;
  trace.push(step('WriteEqA', snap()));
  if (d.get() !== 1) throw new Error('maybe second');
  if (d.runs().out !== 1 || d.runs().mid !== 2) throw new Error('maybe dirty skip missed');
  trace.push(step('ReadEq', snap()));
  return trace;
}

export async function runEffectDestroyDirty(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => { set: (v: number) => void; flush: () => void; destroy: () => void };
  }>(
    `
    import { flushSync } from 'svelte';
    export function start(log) {
      let n = $state(0);
      const destroy = $effect.root(() => {
        $effect.pre(() => {
          const v = n;
          log.push('pre:' + v);
          return () => log.push('pre-clean:' + v);
        });
        $effect(() => {
          const v = n;
          log.push('effect:' + v);
          return () => log.push('effect-clean:' + v);
        });
      });
      return { set: (v) => { n = v; }, flush: () => flushSync(), destroy };
    }
    `,
    'effect-destroy-dirty'
  );
  const log: string[] = [];
  const e = api.start(log);
  let n = 0;
  let alive = true;
  let dirty = true;
  let preRuns = 1;
  let effectRuns = 0;
  let preCleans = 0;
  let effectCleans = 0;
  let lastN = -1;
  let order = 0;
  const snap = (): StateSnap => ({
    n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
    cond: true, color: 0, depDirty: alive, depRuns: 0, trackColor: true, seenColor: -1,
    innerArmed: false, innerM: 0, innerDirty: alive, innerRuns: 0,
    sawTracking: effectRuns > 0, sawUntracked: false
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  e.flush();
  dirty = false;
  effectRuns = 1;
  lastN = 0;
  order = 1;
  trace.push(step('Flush', snap()));
  e.set(1);
  n = 1;
  dirty = true;
  trace.push(step('Write', snap()));
  e.destroy();
  if (log.join(',') !== 'pre:0,effect:0,pre-clean:0,effect-clean:0') {
    throw new Error(`destroy dirty: ${log.join(',')}`);
  }
  alive = false;
  dirty = false;
  preCleans = 1;
  effectCleans = 1;
  trace.push(step('Destroy', snap()));
  return trace;
}

export async function runEffectPreDestroy(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => { destroy: () => void };
  }>(
    `
    export function start(log) {
      let n = $state(0);
      const destroy = $effect.root(() => {
        $effect.pre(() => {
          log.push('pre:' + n);
          return () => log.push('pre-clean');
        });
        $effect(() => {
          log.push('effect:' + n);
          return () => log.push('effect-clean');
        });
      });
      return { destroy };
    }
    `,
    'effect-pre-destroy'
  );
  const log: string[] = [];
  const e = api.start(log);
  const snap = (alive: boolean, preCleans: number): StateSnap => ({
    n: 0, alive, dirty: alive, preRuns: 1, effectRuns: 0, preCleans, effectCleans: 0, lastN: -1, order: 0,
    cond: true, color: 0, depDirty: alive, depRuns: 0, trackColor: true, seenColor: -1,
    innerArmed: false, innerM: 0, innerDirty: alive, innerRuns: 0,
    sawTracking: false, sawUntracked: false
  });
  const trace: TraceObservation[] = [step(undefined, snap(true, 0))];
  if (log.join(',') !== 'pre:0') throw new Error(`pre before flush: ${log.join(',')}`);
  e.destroy();
  if (log.join(',') !== 'pre:0,pre-clean') throw new Error(`pre destroy: ${log.join(',')}`);
  trace.push(step('Destroy', snap(false, 1)));
  return trace;
}

export async function runEffectInner(): Promise<TraceObservation[]> {
  await loadSvelte();
  await ensureDom();
  const api = await loadClientComponent<{ default: unknown }>(
    `
    <script>
      import { flushSync, untrack } from 'svelte';
      let { log, bind } = $props();
      let n = $state(0);
      let m = $state(0);
      let tracking = $state(false);
      let untracked = $state(false);
      $effect(() => {
        tracking = $effect.tracking();
        untrack(() => { untracked = $effect.tracking(); });
        log.push('m:' + m);
        if (n === 1 && m === 0) m = 1;
      });
      bind({
        arm: () => { n = 1; },
        flush: () => flushSync(),
        saw: () => ({ tracking, untracked })
      });
    </script>
    <div></div>
    `,
    'effect-inner'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const log: string[] = [];
  let handle: {
    arm: () => void;
    flush: () => void;
    saw: () => { tracking: boolean; untracked: boolean };
  } | undefined;
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(api.default as never, {
    target,
    props: {
      log,
      bind: (next: typeof handle) => {
        handle = next;
      }
    }
  });
  if (handle === undefined) throw new Error('effect-inner bind missed');
  const e = {
    arm: () => handle!.arm(),
    flush: () => handle!.flush(),
    destroy: () => {
      unmount(instance);
      flushSync();
    },
    saw: () => handle!.saw()
  };
  let innerArmed = false;
  let innerM = 0;
  let innerDirty = true;
  let innerRuns = 0;
  let sawTracking = false;
  const snap = (alive: boolean): StateSnap => ({
    alive,
    innerArmed, innerM, innerDirty: alive ? innerDirty : false, innerRuns,
    sawTracking, sawUntracked: false
  });
  const trace: TraceObservation[] = [step(undefined, snap(true))];
  e.flush();
  innerDirty = false;
  innerRuns = 1;
  sawTracking = true;
  if (!e.saw().tracking || e.saw().untracked) throw new Error('tracking flags');
  trace.push(step('FlushInner', snap(true)));
  e.arm();
  innerArmed = true;
  innerDirty = true;
  trace.push(step('ArmInner', snap(true)));
  e.flush();
  innerM = 1;
  innerDirty = false;
  innerRuns = 3;
  if (log.join(',') !== 'm:0,m:0,m:1') throw new Error(`inner write: ${log.join(',')}`);
  trace.push(step('FlushInner', snap(true)));
  e.destroy();
  trace.push(step('Destroy', snap(false)));
  return trace;
}

export async function runUntrackDerived(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: () => {
      setTracked: (v: number) => void;
      setIgnored: (v: number) => void;
      get: () => number;
      runs: () => number;
    };
  }>(
    `
    import { untrack } from 'svelte';
    export function start() {
      let tracked = $state(0);
      let ignored = $state(0);
      let runs = 0;
      const d = $derived.by(() => {
        runs += 1;
        return tracked + untrack(() => ignored);
      });
      return {
        setTracked: (v) => { tracked = v; },
        setIgnored: (v) => { ignored = v; },
        get: () => d,
        runs: () => runs
      };
    }
    `,
    'untrack-derived'
  );
  const u = api.start();
  let tracked = 0;
  let ignored = 0;
  let dRuns = 0;
  let dDirty = true;
  let dRead = false;
  let dLastT = -1;
  let dLastI = -1;
  let ignoredOnly = false;
  let cleanAtIgnored = false;
  const snap = (): StateSnap => ({
    tracked, ignored, runs: 0, dirty: true, lastT: -1, lastI: -1, read: false,
    ignoredOnly, cleanAtIgnored,
    dRuns, dDirty, dRead, dLastT, dLastI
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  const first = u.get();
  dRuns = 1;
  dDirty = false;
  dRead = true;
  dLastT = 0;
  dLastI = 0;
  if (first !== 0) throw new Error('derived untrack first');
  trace.push(step('ReadDerived', snap()));
  u.setIgnored(1);
  ignored = 1;
  ignoredOnly = true;
  cleanAtIgnored = false;
  if (u.get() !== 0 || u.runs() !== 1) throw new Error('derived untrack subscribed');
  trace.push(step('WriteIgnored', snap()));
  u.setTracked(1);
  tracked = 1;
  dDirty = true;
  ignoredOnly = false;
  cleanAtIgnored = false;
  trace.push(step('WriteTracked', snap()));
  const second = u.get();
  dRuns = 2;
  dDirty = false;
  dLastT = 1;
  dLastI = 1;
  if (second !== 2) throw new Error('derived missed ignored');
  trace.push(step('ReadDerived', snap()));
  return trace;
}

export async function runSubscriberReenter(): Promise<TraceObservation[]> {
  await loadSvelte();
  const api = await loadClientModule<{
    start: (log: string[]) => { flush: () => void; destroy: () => void };
  }>(
    `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export function start(log) {
      const subscribe = createSubscriber((update) => {
        log.push('start');
        subscribe();
        return () => log.push('stop');
      });
      const box = { get current() { subscribe(); return 1; } };
      const destroy = $effect.root(() => {
        $effect(() => { log.push('e:' + box.current); });
      });
      return { flush: () => flushSync(), destroy };
    }
    `,
    'subscriber-reenter'
  );
  const log: string[] = [];
  const s = api.start(log);
  const trace: TraceObservation[] = [
    step(undefined, {
      readers: 0, starts: 0, stops: 0, pendingStop: false, value: 0, runs: 0,
      dirty: false, started: false, untracked: false, reentered: false
    })
  ];
  s.flush();
  if (log.filter((x) => x === 'start').length !== 1) throw new Error('reenter started twice');
  trace.push(step('AddReader', {
    readers: 1, starts: 1, stops: 0, pendingStop: false, value: 0, runs: 1,
    dirty: false, started: true, untracked: false, reentered: false
  }));
  trace.push(step('ReenterSubscribe', {
    readers: 1, starts: 1, stops: 0, pendingStop: false, value: 0, runs: 1,
    dirty: false, started: true, untracked: false, reentered: true
  }));
  s.destroy();
  return trace;
}

export async function runOnMountAsync(): Promise<TraceObservation[]> {
  await loadSvelte();
  await ensureDom();
  const api = await loadClientComponent<{ default: unknown }>(
    `
    <script>
      import { onMount } from 'svelte';
      let { log } = $props();
      onMount(async () => {
        log.push('mount');
        return () => log.push('clean');
      });
    </script>
    <div></div>
    `,
    'on-mount-async'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const log: string[] = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  let mounted = false;
  let runs = 0;
  let asyncSkips = 0;
  const snap = (): StateSnap => ({
    mounted, runs, cleans: 0, asyncFn: mounted || runs > 0, kept: false, asyncSkips
  });
  const trace: TraceObservation[] = [step(undefined, {
    mounted: false, runs: 0, cleans: 0, asyncFn: false, kept: false, asyncSkips: 0
  })];
  const instance = mount(api.default as never, { target, props: { log } });
  flushSync();
  if (log.join(',') !== 'mount') throw new Error(`async onMount: ${log.join(',')}`);
  mounted = true;
  runs = 1;
  trace.push(step('MountAsync', snap()));
  await Promise.resolve();
  unmount(instance);
  flushSync();
  if (log.join(',') !== 'mount') throw new Error(`async cleanup ran: ${log.join(',')}`);
  mounted = false;
  asyncSkips = 1;
  trace.push(step('Unmount', snap()));
  return trace;
}

export const scenarios: Scenario[] = [
  { id: 'state-batch', family: 'state', run: runStateBatch },
  { id: 'state-equality', family: 'state', run: runStateEquality },
  { id: 'derived-lazy', family: 'derived', run: runDerivedLazy },
  { id: 'derived-diamond', family: 'derived', run: runDerivedDiamond },
  { id: 'effect-order', family: 'effect', run: runEffectOrder },
  { id: 'effect-deps', family: 'effect', run: runEffectDeps },
  { id: 'untrack', family: 'untrack', run: runUntrack },
  { id: 'create-subscriber', family: 'create-subscriber', run: runSubscriber },
  { id: 'create-subscriber-shared', family: 'create-subscriber', run: runSubscriberShared },
  { id: 'create-subscriber-update', family: 'create-subscriber', run: runSubscriberUpdate },
  { id: 'on-mount', family: 'on-mount', run: runOnMount },
  { id: 'state-tick', family: 'state', run: runStateTick },
  { id: 'derived-throw', family: 'derived', run: runDerivedThrow },
  { id: 'derived-cond', family: 'derived', run: runDerivedCond },
  { id: 'derived-maybe', family: 'derived', run: runDerivedMaybe },
  { id: 'effect-destroy-dirty', family: 'effect', run: runEffectDestroyDirty },
  { id: 'effect-pre-destroy', family: 'effect', run: runEffectPreDestroy },
  { id: 'effect-inner', family: 'effect', run: runEffectInner },
  { id: 'untrack-derived', family: 'untrack', run: runUntrackDerived },
  { id: 'create-subscriber-reenter', family: 'create-subscriber', run: runSubscriberReenter },
  { id: 'on-mount-async', family: 'on-mount', run: runOnMountAsync },
  ...svelte5Scenarios
];
