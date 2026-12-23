import type { TraceObservation, TraceValue } from '../types.ts';
import { loadClientModule } from './compile.ts';

async function loadKit() {
  const { getKitTarget, resolveExportHref } = await import('../svelte-target.ts');
  const target = getKitTarget();
  if (target.source === 'pin') return import('@sveltejs/kit');
  return import(resolveExportHref(target, '.', 'server'));
}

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

type Snap = Record<string, TraceValue>;

function step(action: string | undefined, state: Snap): TraceObservation {
  return action === undefined ? { state } : { action, state };
}

export async function fuzzKitLoad(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  let env = 1;
  let kind = 0;
  let source = 0;
  let data = -1;
  let dep = false;
  let inflight = 0;
  let token = 0;
  let loadTok = 0;
  let stale = false;
  let runs = 0;
  let skipped = false;
  let hit = false;
  const snap = (): Snap => ({
    env, kind, source, data, dep, inflight, token, loadTok, stale, runs, skipped, hit
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  const ops = [
    'SetServer',
    'SetClient',
    'WriteSource',
    'StartUniversal',
    'StartServer',
    'Depends',
    'Fetch',
    'StartRace',
    'FinishStale',
    'FinishLoad',
    'Invalidate',
    'InvalidateAll'
  ] as const;
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, [...ops]);
    if (op === 'SetServer' && inflight === 0 && runs === 0) {
      env = 0;
      trace.push(step('SetServer', snap()));
    } else if (op === 'SetClient' && inflight === 0 && runs === 0) {
      env = 1;
      trace.push(step('SetClient', snap()));
    } else if (op === 'WriteSource' && inflight === 0 && source < 1) {
      source += 1;
      skipped = false;
      hit = false;
      trace.push(step('WriteSource', snap()));
    } else if ((op === 'StartUniversal' || op === 'StartServer') && inflight === 0 && runs < 2 && token < 2) {
      kind = op === 'StartUniversal' ? 1 : 2;
      dep = false;
      inflight = 1;
      token += 1;
      loadTok = token;
      stale = false;
      skipped = false;
      hit = false;
      trace.push(step(op, snap()));
    } else if (op === 'Depends' && inflight !== 0) {
      if (!(env === 0 && kind === 1)) dep = true;
      trace.push(step('Depends', snap()));
    } else if (op === 'Fetch' && inflight !== 0) {
      if (env === 1 && kind === 1) dep = true;
      trace.push(step('Fetch', snap()));
    } else if (op === 'StartRace' && inflight === 1 && token < 2) {
      token += 1;
      loadTok = token;
      inflight = 2;
      dep = false;
      stale = false;
      trace.push(step('StartRace', snap()));
    } else if (op === 'FinishStale' && inflight === 2) {
      inflight = 1;
      stale = true;
      trace.push(step('FinishStale', snap()));
    } else if (op === 'FinishLoad' && inflight === 1 && loadTok === token) {
      data = source;
      runs += 1;
      inflight = 0;
      stale = false;
      trace.push(step('FinishLoad', snap()));
    } else if (op === 'Invalidate' && inflight === 0 && runs > 0) {
      if (dep && runs < 2 && token < 2) {
        inflight = 1;
        token += 1;
        loadTok = token;
        dep = false;
        hit = true;
        skipped = false;
        stale = false;
      } else {
        skipped = true;
        hit = false;
      }
      trace.push(step('Invalidate', snap()));
    } else if (op === 'InvalidateAll' && inflight === 0 && runs > 0 && runs < 2 && token < 2) {
      inflight = 1;
      token += 1;
      loadTok = token;
      dep = false;
      hit = true;
      skipped = false;
      stale = false;
      trace.push(step('InvalidateAll', snap()));
    }
  }
  return trace;
}

export async function fuzzKitSsrIsolation(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  const sharedMod = await loadClientModule<{
    bump: () => number;
    read: () => number;
    reset: () => void;
  }>(
    `
    let n = $state(0);
    export function bump() { n += 1; return n; }
    export function read() { return n; }
    export function reset() { n = 0; }
    `,
    `fuzz-kit-ssr-${seed}`
  );
  sharedMod.reset();
  let liveA = false;
  let liveB = false;
  let isoA = -1;
  let isoB = -1;
  let shared = 0;
  let seenA = -1;
  let seenB = -1;
  let readA = false;
  let readB = false;
  let sharedUsed = false;
  let leaked = false;
  let wroteA = false;
  const snap = (): Snap => ({
    liveA, liveB, isoA, isoB, shared, seenA, seenB, readA, readB, sharedUsed, leaked, wroteA
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  const ops = [
    'StartA',
    'StartB',
    'WriteIsoA',
    'WriteIsoB',
    'WriteSharedA',
    'WriteSharedB',
    'ReadIsoA',
    'ReadIsoB',
    'ReadSharedA',
    'ReadSharedB',
    'EndA',
    'EndB'
  ] as const;
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, [...ops]);
    if (op === 'StartA' && !liveA) {
      liveA = true;
      isoA = 0;
      readA = false;
      seenA = -1;
      trace.push(step('StartA', snap()));
    } else if (op === 'StartB' && !liveB) {
      liveB = true;
      isoB = 0;
      readB = false;
      seenB = -1;
      trace.push(step('StartB', snap()));
    } else if (op === 'WriteIsoA' && liveA) {
      isoA = Math.floor(rand() * 2);
      wroteA = true;
      readA = false;
      trace.push(step('WriteIsoA', snap()));
    } else if (op === 'WriteIsoB' && liveB) {
      isoB = Math.floor(rand() * 2);
      readB = false;
      trace.push(step('WriteIsoB', snap()));
    } else if (op === 'WriteSharedA' && liveA) {
      const v = Math.floor(rand() * 2);
      sharedMod.reset();
      for (let n = 0; n < v; n += 1) sharedMod.bump();
      shared = sharedMod.read();
      sharedUsed = true;
      wroteA = true;
      trace.push(step('WriteSharedA', snap()));
    } else if (op === 'WriteSharedB' && liveB) {
      const v = Math.floor(rand() * 2);
      sharedMod.reset();
      for (let n = 0; n < v; n += 1) sharedMod.bump();
      shared = sharedMod.read();
      sharedUsed = true;
      trace.push(step('WriteSharedB', snap()));
    } else if (op === 'ReadIsoA' && liveA) {
      seenA = isoA;
      readA = true;
      trace.push(step('ReadIsoA', snap()));
    } else if (op === 'ReadIsoB' && liveB) {
      seenB = isoB;
      readB = true;
      trace.push(step('ReadIsoB', snap()));
    } else if (op === 'ReadSharedA' && liveA) {
      seenA = sharedMod.read();
      shared = seenA;
      readA = true;
      sharedUsed = true;
      leaked = leaked || (wroteA && liveB && shared !== isoA);
      trace.push(step('ReadSharedA', snap()));
    } else if (op === 'ReadSharedB' && liveB) {
      seenB = sharedMod.read();
      shared = seenB;
      readB = true;
      sharedUsed = true;
      leaked = leaked || (wroteA && liveA && shared !== isoB);
      trace.push(step('ReadSharedB', snap()));
    } else if (op === 'EndA' && liveA) {
      liveA = false;
      trace.push(step('EndA', snap()));
    } else if (op === 'EndB' && liveB) {
      liveB = false;
      trace.push(step('EndB', snap()));
    }
  }
  return trace;
}

export async function fuzzKitNavigate(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  let url = 0;
  let dest = 0;
  let prev = 0;
  let pending = false;
  let cancelled = false;
  let navigating = false;
  let beforeN = 0;
  let afterN = 0;
  let asyncLate = false;
  let gotos = 0;
  const snap = (): Snap => ({
    url, dest, prev, pending, cancelled, navigating, beforeN, afterN, asyncLate, gotos
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['Goto', 'Cancel', 'AsyncCancel', 'Complete'] as const);
    if (op === 'Goto' && !pending && gotos < 2) {
      const next = url === 0 ? 1 : 0;
      dest = next;
      prev = url;
      pending = true;
      navigating = true;
      cancelled = false;
      asyncLate = false;
      beforeN += 1;
      gotos += 1;
      trace.push(step('Goto', snap()));
    } else if (op === 'Cancel' && pending && !asyncLate) {
      cancelled = true;
      pending = false;
      navigating = false;
      trace.push(step('Cancel', snap()));
    } else if (op === 'AsyncCancel' && pending) {
      asyncLate = true;
      trace.push(step('AsyncCancel', snap()));
    } else if (op === 'Complete' && pending && !cancelled) {
      url = dest;
      pending = false;
      navigating = false;
      afterN += 1;
      trace.push(step('Complete', snap()));
    }
  }
  return trace;
}

export async function fuzzKitForms(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  let phase = 0;
  let result = 0;
  let didReset = false;
  let invalidated = false;
  let applied = false;
  let redirected = false;
  let errored = false;
  let runs = 0;
  const snap = (): Snap => ({
    phase, result, didReset, invalidated, applied, redirected, errored, runs
  });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['Submit', 'Enhance', 'Idle'] as const);
    if (op === 'Submit' && phase === 0 && runs < 2) {
      result = 1 + Math.floor(rand() * 4);
      phase = 1;
      didReset = false;
      invalidated = false;
      applied = false;
      redirected = false;
      errored = false;
      runs += 1;
      trace.push(step('Submit', snap()));
    } else if (op === 'Enhance' && phase === 1) {
      phase = 2;
      applied = true;
      if (result === 1) {
        didReset = true;
        invalidated = true;
      } else if (result === 3) {
        redirected = true;
        invalidated = true;
      } else if (result === 4) {
        errored = true;
      }
      trace.push(step('Enhance', snap()));
    } else if (op === 'Idle' && phase === 2) {
      phase = 0;
      trace.push(step('Idle', snap()));
    }
  }
  return trace;
}

export async function fuzzStaleAsyncWrite(seed: number, steps: number): Promise<TraceObservation[]> {
  const rand = rng(seed);
  let value = 0;
  let gen = 0;
  let token = 0;
  let inflight = false;
  let editing = false;
  let stale = 0;
  let runs = 0;
  const maxN = 1;
  const maxRuns = 2;
  const snap = (): Snap => ({ value, gen, token, inflight, editing, stale, runs });
  const trace: TraceObservation[] = [step(undefined, snap())];
  const ops = ['UserEdit', 'EndEdit', 'StartAsync', 'ResolveGuarded'] as const;
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, [...ops]);
    if (op === 'UserEdit' && gen < maxRuns + maxN) {
      const next = value === 0 ? 1 : 0;
      if (next !== value) {
        editing = true;
        value = next;
        gen += 1;
        trace.push(step('UserEdit', snap()));
      }
    } else if (op === 'EndEdit' && editing) {
      editing = false;
      trace.push(step('EndEdit', snap()));
    } else if (op === 'StartAsync' && !inflight && !editing && runs < maxRuns && gen < maxRuns + maxN) {
      inflight = true;
      gen += 1;
      token = gen;
      runs += 1;
      trace.push(step('StartAsync', snap()));
    } else if (op === 'ResolveGuarded' && inflight) {
      inflight = false;
      if (token === gen && !editing) value = (value + 1) % (maxN + 1);
      trace.push(step('ResolveGuarded', snap()));
    }
  }
  return trace;
}

export async function fuzzKitControlFlow(seed: number, steps: number): Promise<TraceObservation[]> {
  const { error, isHttpError, isRedirect, redirect } = await loadKit();
  const rand = rng(seed);
  let thrown = 0;
  let caught = false;
  let swallowed = false;
  let rethrown = false;
  let handled = 0;
  let runs = 0;
  const snap = (): Snap => ({ thrown, caught, swallowed, rethrown, handled, runs });
  const trace: TraceObservation[] = [step(undefined, snap())];
  for (let i = 0; i < steps; i += 1) {
    const op = pick(rand, ['ThrowRedirect', 'ThrowError', 'CatchSwallow', 'CatchRethrow', 'KitHandle', 'Reset'] as const);
    if (op === 'ThrowRedirect' && thrown === 0 && runs < 2) {
      try {
        redirect(303, '/next');
      } catch (err) {
        if (!isRedirect(err)) throw err;
      }
      thrown = 1;
      runs += 1;
      trace.push(step('ThrowRedirect', snap()));
    } else if (op === 'ThrowError' && thrown === 0 && runs < 2) {
      try {
        error(404, 'missing');
      } catch (err) {
        if (!isHttpError(err)) throw err;
      }
      thrown = 2;
      runs += 1;
      trace.push(step('ThrowError', snap()));
    } else if (op === 'CatchSwallow' && thrown !== 0 && !caught && handled === 0) {
      caught = true;
      swallowed = true;
      handled = 3;
      trace.push(step('CatchSwallow', snap()));
    } else if (op === 'CatchRethrow' && (thrown === 1 || thrown === 2) && !caught && handled === 0) {
      caught = true;
      rethrown = true;
      trace.push(step('CatchRethrow', snap()));
    } else if (op === 'KitHandle' && handled === 0 && (thrown === 1 || thrown === 2) && !swallowed && (!caught || rethrown)) {
      handled = thrown;
      trace.push(step('KitHandle', snap()));
    } else if (op === 'Reset' && handled !== 0) {
      thrown = 0;
      caught = false;
      swallowed = false;
      rethrown = false;
      handled = 0;
      trace.push(step('Reset', snap()));
    }
  }
  return trace;
}
