import { checkFamily, conformFamily } from './checker.ts';
import { fuzzFamily } from './harness/fuzz.ts';
import { FAMILY_IDS, isFamilyId, loadFamily, type FamilyId } from './models.ts';
import { configureTargets, getKitTarget, getSvelteTarget, type PackageTarget } from './svelte-target.ts';
import type { CheckVerdict, TraceObservation } from './types.ts';

const DEFAULT_SEEDS = [1, 2, 3, 7, 11];

export type ConformanceOptions = {
  sveltePath?: string;
  kitPath?: string;
  only?: string;
  seed?: number;
  seeds?: number[];
  steps?: number;
  json?: boolean;
  models?: boolean;
  fuzz?: boolean;
};

export type ConformanceFailure = {
  kind: 'model' | 'fuzz';
  family: string;
  seed?: number;
  verdict: CheckVerdict;
  trace?: TraceObservation[];
};

export type ConformanceReport = {
  svelte: PackageTarget;
  kit: PackageTarget;
  seeds: number[];
  families: string[];
  modelOk: number;
  fuzzOk: number;
  failures: ConformanceFailure[];
  exit: number;
};

export const CONFORMANCE_JSON_KEYS = [
  'svelte',
  'kit',
  'seeds',
  'families',
  'modelOk',
  'fuzzOk',
  'failures',
  'exit'
] as const;

function minimalTrace(trace: TraceObservation[] | undefined): TraceObservation[] | undefined {
  if (!trace || trace.length === 0) return trace;
  if (trace.length <= 6) return trace;
  return [trace[0]!, ...trace.slice(-4)];
}

export async function runConformance(opts: ConformanceOptions = {}): Promise<ConformanceReport> {
  const targets: { sveltePath?: string; kitPath?: string } = {};
  if (opts.sveltePath !== undefined) targets.sveltePath = opts.sveltePath;
  if (opts.kitPath !== undefined) targets.kitPath = opts.kitPath;
  configureTargets(targets);
  const svelte = getSvelteTarget();
  const kit = getKitTarget();
  if (opts.only !== undefined && !isFamilyId(opts.only)) {
    throw new Error(`unknown family ${opts.only}`);
  }
  const families: FamilyId[] =
    opts.only === undefined ? [...FAMILY_IDS] : [opts.only as FamilyId];
  const seeds =
    opts.seed !== undefined
      ? [opts.seed]
      : opts.seeds !== undefined
        ? opts.seeds
        : DEFAULT_SEEDS;
  const steps = opts.steps ?? 10;
  const runModels = opts.models !== false;
  const runFuzz = opts.fuzz !== false;
  const failures: ConformanceFailure[] = [];
  let modelOk = 0;
  let fuzzOk = 0;

  if (runModels) {
    for (const id of families) {
      const verdict = checkFamily(loadFamily(id));
      if (verdict.status === 'ok') modelOk += 1;
      else failures.push({ kind: 'model', family: id, verdict });
    }
  }

  if (runFuzz) {
    for (const id of families) {
      for (const seed of seeds) {
        const result = await fuzzFamily(id, seed, steps);
        if (result.verdict.status === 'ok') fuzzOk += 1;
        else {
          failures.push({
            kind: 'fuzz',
            family: id,
            seed,
            verdict: result.verdict,
            trace: result.trace
          });
        }
      }
    }
  }

  return {
    svelte,
    kit,
    seeds,
    families,
    modelOk,
    fuzzOk,
    failures,
    exit: failures.length === 0 ? 0 : 1
  };
}

export function printConformance(report: ConformanceReport, json: boolean): void {
  if (json) {
    const failures: ConformanceFailure[] = report.failures.map((f) => {
      const out: ConformanceFailure = {
        kind: f.kind,
        family: f.family,
        verdict: f.verdict
      };
      if (f.seed !== undefined) out.seed = f.seed;
      const trace = minimalTrace(f.trace);
      if (trace !== undefined) out.trace = trace;
      return out;
    });
    const payload: ConformanceReport = {
      svelte: report.svelte,
      kit: report.kit,
      seeds: report.seeds,
      families: report.families,
      modelOk: report.modelOk,
      fuzzOk: report.fuzzOk,
      failures,
      exit: report.exit
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(
    `svelte: ${report.svelte.version} (${report.svelte.source}) ${report.svelte.root}`
  );
  console.log(`kit: ${report.kit.version} (${report.kit.source}) ${report.kit.root}`);
  console.log(`families: ${report.families.join(', ')}`);
  console.log(`seeds: ${report.seeds.join(',')}`);
  console.log(`models ok: ${report.modelOk}/${report.families.length}`);
  console.log(
    `fuzz ok: ${report.fuzzOk}/${report.families.length * report.seeds.length}`
  );

  if (report.failures.length === 0) {
    console.log('conformance: ok');
    return;
  }

  const first = report.failures[0]!;
  console.log(`conformance: FAIL (${report.failures.length})`);
  console.log(
    `counterexample: ${first.kind} family=${first.family}` +
      (first.seed === undefined ? '' : ` seed=${first.seed}`) +
      ` status=${first.verdict.status}` +
      (first.verdict.name ? ` name=${first.verdict.name}` : '') +
      (first.verdict.message ? ` message=${first.verdict.message}` : '')
  );
  const trace = minimalTrace(first.trace);
  if (trace) {
    for (const obs of trace) {
      const action = obs.action === undefined ? '-' : obs.action;
      console.log(`  ${action} ${JSON.stringify(obs.state)}`);
    }
  }
}
