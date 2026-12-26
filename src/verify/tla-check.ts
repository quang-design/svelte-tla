import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { TraceStep, TraceValue } from '../types.ts';

export type TlaTsResult = {
  status: 'ok' | 'violation' | 'error';
  name?: string;
  trace: TraceStep[];
  message?: string;
};

function tlaTimeoutColdMs(): number {
  return Number(process.env.SVELTE_TLA_TLA_TIMEOUT_COLD_MS) || 45_000;
}

function tlaTimeoutWarmMs(): number {
  return Number(process.env.SVELTE_TLA_TLA_TIMEOUT_WARM_MS) || 15_000;
}

function asTraceValue(value: unknown): TraceValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'bigint') return Number(value);
  return String(value);
}

function asState(state: Record<string, unknown> | undefined): Record<string, TraceValue> {
  const out: Record<string, TraceValue> = {};
  if (!state) return out;
  for (const [key, value] of Object.entries(state)) out[key] = asTraceValue(value);
  return out;
}

let tlaGate: Promise<void> = Promise.resolve();
let tlaFileSeq = 0;
let sharedWorker: Worker | null = null;
let workerWarmed = false;

async function withTlaLock<T>(work: () => Promise<T>): Promise<T> {
  let release!: () => void;
  const previous = tlaGate;
  tlaGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await work();
  } finally {
    release();
  }
}

function mapResult(result: {
  status: string;
  violation?: { name?: string; trace: Array<{ state?: Record<string, unknown>; action?: string }> };
  failure?: { message?: string };
}): TlaTsResult {
  if (result.status === 'success') return { status: 'ok', trace: [] };
  if (result.status === 'invariant-violation' && result.violation) {
    const trace: TraceStep[] = result.violation.trace.map((step) => {
      const mapped: TraceStep = { state: asState(step.state as Record<string, unknown>) };
      if (step.action) mapped.action = step.action;
      return mapped;
    });
    return result.violation.name
      ? { status: 'violation', name: result.violation.name, trace }
      : { status: 'violation', trace };
  }
  return {
    status: 'error',
    trace: [],
    message: result.failure?.message ?? result.status
  };
}

function workerPath(): URL {
  const js = new URL('./tla-worker.js', import.meta.url);
  if (existsSync(fileURLToPath(js))) return js;
  return new URL('./tla-worker.ts', import.meta.url);
}

function workerExecArgv(): string[] {
  const args = [...process.execArgv];
  if (!args.includes('--conditions=browser')) args.unshift('--conditions=browser');
  return args;
}

function spawnWorker(): Worker {
  workerWarmed = false;
  const worker = new Worker(workerPath(), {
    execArgv: workerExecArgv()
  });
  worker.on('error', () => {
    if (sharedWorker === worker) sharedWorker = null;
    workerWarmed = false;
  });
  worker.on('exit', () => {
    if (sharedWorker === worker) sharedWorker = null;
    workerWarmed = false;
  });
  return worker;
}

function getWorker(): Worker {
  if (!sharedWorker) sharedWorker = spawnWorker();
  return sharedWorker;
}

async function killWorker(worker: Worker): Promise<void> {
  if (sharedWorker === worker) sharedWorker = null;
  workerWarmed = false;
  try {
    await worker.terminate();
  } catch {
    /* already dead */
  }
}

export async function runTlaTs(source: string, fileName = 'slice.tla.ts'): Promise<TlaTsResult> {
  const uniqueName = fileName.replace(/\.tla\.ts$/i, '') + `-${++tlaFileSeq}.tla.ts`;
  return withTlaLock(async () => {
    return await new Promise<TlaTsResult>((resolve) => {
      let settled = false;
      let timedOut = false;
      const worker = getWorker();
      const timeoutMs = workerWarmed ? tlaTimeoutWarmMs() : tlaTimeoutColdMs();
      const finish = (value: TlaTsResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        resolve(value);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        void killWorker(worker).finally(() => {
          finish({ status: 'error', trace: [], message: 'tla-ts timeout' });
        });
      }, timeoutMs);
      const onMessage = (message: { ok: boolean; result?: Parameters<typeof mapResult>[0]; message?: string }) => {
        workerWarmed = true;
        if (!message?.ok) {
          finish({ status: 'error', trace: [], message: message?.message ?? 'tla-ts worker failed' });
          return;
        }
        finish(mapResult(message.result!));
      };
      const onError = (error: Error) => {
        if (timedOut) return;
        void killWorker(worker).finally(() => {
          finish({
            status: 'error',
            trace: [],
            message: error instanceof Error ? error.message : String(error)
          });
        });
      };
      const onExit = (code: number) => {
        if (timedOut) return;
        finish({
          status: 'error',
          trace: [],
          message: code === 0 ? 'tla-ts worker exited' : `tla-ts worker exit ${code}`
        });
      };
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      worker.postMessage({ source, fileName: uniqueName });
    });
  });
}

export function formatTrace(trace: TraceStep[]): string {
  return trace
    .map((step) => step.action ?? 'Init')
    .filter((action, index) => !(index === 0 && action === 'Init'))
    .join(' -> ');
}
