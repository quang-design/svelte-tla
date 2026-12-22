import { check, conform, type Observation } from 'everystate';
import { loadConfig, loadFamily, loadModules } from './models.ts';
import type { CheckVerdict, ModelFamily, TraceObservation } from './types.ts';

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

function fromCheckStatus(status: string, exit: number, name?: string): CheckVerdict {
  if (status === 'ok') return verdict('ok', exit);
  if (status === 'invariant' || status === 'invariant-init') return verdict('invariant', exit, name);
  return verdict('error', exit, name);
}

function fromConformStatus(status: string, exit: number, name?: string): CheckVerdict {
  if (status === 'conforms') return verdict('ok', exit);
  if (status === 'mismatch') return verdict('mismatch', exit, name);
  if (status === 'invariant') return verdict('invariant', exit, name);
  return verdict('error', exit, name);
}

export function checkFamily(family: ModelFamily, config = loadConfig(family)): CheckVerdict {
  rejectJavaChecker();
  try {
    const { result } = check({
      root: family.module,
      modules: loadModules(family),
      config
    });
    return fromCheckStatus(result.status, result.exit, result.name);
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
    return fromConformStatus(result.status, result.exit, result.name);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return verdict('error', 255, message);
  }
}

export function conformFamilyId(id: string, trace: string | TraceObservation[]): CheckVerdict {
  return conformFamily(loadFamily(id), trace);
}
