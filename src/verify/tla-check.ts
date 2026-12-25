import { check, compile } from 'tla';
import type { TraceStep, TraceValue } from '../types.ts';

export type TlaTsResult = {
  status: 'ok' | 'violation' | 'error';
  name?: string;
  trace: TraceStep[];
  message?: string;
};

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

export async function runTlaTs(source: string, fileName = 'slice.tla.ts'): Promise<TlaTsResult> {
  return withTlaLock(async () => {
    try {
      const compiled = await compile({ source, fileName });
      const result = await check({
        source: compiled.source,
        config: compiled.config,
        loadModule: compiled.loadModule,
        preparedModules: compiled.preparedModules,
        onPrint: () => {}
      });
      if (result.status === 'success') return { status: 'ok', trace: [] };
      if (result.status === 'invariant-violation' && result.violation) {
        const trace: TraceStep[] = result.violation.trace.map((step) => {
          const mapped: TraceStep = { state: asState(step.state as Record<string, unknown>) };
          if (step.action) mapped.action = step.action;
          return mapped;
        });
        return { status: 'violation', name: result.violation.name, trace };
      }
      return {
        status: 'error',
        trace: [],
        message: result.failure?.message ?? result.status
      };
    } catch (error) {
      return {
        status: 'error',
        trace: [],
        message: error instanceof Error ? error.message : String(error)
      };
    }
  });
}

export function formatTrace(trace: TraceStep[]): string {
  return trace
    .map((step) => step.action ?? 'Init')
    .filter((action, index) => !(index === 0 && action === 'Init'))
    .join(' -> ');
}
