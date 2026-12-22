import { check, conform, type Observation } from 'everystate';
import { loadConfig, loadFamily, loadModules } from './models.ts';
import type { CheckVerdict, ModelFamily, TraceObservation, TraceStep, TraceValue } from './types.ts';

const JAVA_CHECKERS = ['java', 'tlc', 'tla2tools'];

export function rejectJavaChecker(name = process.env.TLA_CHECKER): void {
  if (!name) return;
  const lowered = name.toLowerCase();
  if (JAVA_CHECKERS.some((token) => lowered.includes(token))) {
    throw new Error(`TLA_CHECKER=${name} is rejected; svelte-tla uses everystate and does not run Java`);
  }
}

function verdict(status: CheckVerdict['status'], exit: number, name?: string): CheckVerdict {
  return name === undefined ? { status, exit } : { status, name, exit };
}

type EverystateCheck = {
  status: string;
  exit: number;
  name?: string;
  message?: string;
  trace?: Array<{ action?: { name?: string } | string | null; state?: TraceValue[] }>;
};

type EverystateConform = {
  status: string;
  exit: number;
  name?: string;
  message?: string;
  failed?: { observation?: TraceObservation };
  nearest?: Array<{ action: string; differs: Array<{ var: string; observed: TraceValue; expected: TraceValue }> }>;
};

function fromCheckResult(result: EverystateCheck): CheckVerdict {
  if (result.status === 'ok') return verdict('ok', result.exit);
  const status = result.status === 'invariant' || result.status === 'invariant-init' ? 'invariant' : 'error';
  const out = verdict(status, result.exit, result.name);
  if (result.message) out.message = result.message;
  if (result.trace) {
    out.trace = result.trace.map((step) => {
      const action = typeof step.action === 'string' ? step.action : step.action?.name;
      const mapped: TraceStep = { state: step.state ?? [] };
      if (action) mapped.action = action;
      return mapped;
    });
  }
  return out;
}

function fromConformResult(result: EverystateConform): CheckVerdict {
  if (result.status === 'conforms') return verdict('ok', result.exit);
  const status =
    result.status === 'mismatch' ? 'mismatch' : result.status === 'invariant' ? 'invariant' : 'error';
  const out = verdict(status, result.exit, result.name);
  if (result.message) out.message = result.message;
  if (result.failed?.observation) out.failed = result.failed.observation;
  if (result.nearest) out.nearest = result.nearest;
  return out;
}

export function checkFamily(family: ModelFamily, config = loadConfig(family)): CheckVerdict {
  rejectJavaChecker();
  try {
    const { result } = check({
      root: family.module,
      modules: loadModules(family),
      config
    });
    return fromCheckResult(result as EverystateCheck);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return verdict('error', 255, message);
  }
}

export function checkFamilyId(id: string, config?: string): CheckVerdict {
  return checkFamily(loadFamily(id), config);
}

export function traceToJsonl(trace: TraceObservation[]): string {
  return trace.map((step) => JSON.stringify(step)).join('\n') + '\n';
}

export function conformFamily(
  family: ModelFamily,
  trace: string | TraceObservation[],
  config = loadConfig(family)
): CheckVerdict {
  rejectJavaChecker();
  try {
    const input: string | Observation[] = typeof trace === 'string' ? trace : trace;
    const result = conform({
      root: family.module,
      modules: loadModules(family),
      config,
      trace: input
    });
    return fromConformResult(result as EverystateConform);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return verdict('error', 255, message);
  }
}

export function conformFamilyId(id: string, trace: string | TraceObservation[]): CheckVerdict {
  return conformFamily(loadFamily(id), trace);
}
