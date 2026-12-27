import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { HazardFinding, HazardKind } from '../types.ts';
import { discoverRepo } from './discover.ts';
import { emitTlaTs, invariantOf } from './emit-tla-ts.ts';
import { detectHazards } from './hazards.ts';
import { extractAppModel, slicesOf, type FlowSlice, type LifecycleSiteKind } from './ir.ts';
import { confirmFindings } from './runtime.ts';
import { formatTrace, runTlaTs } from './tla-check.ts';

export type { HazardFinding, HazardKind, VerifyVerdict } from '../types.ts';
export { discoverRepo } from './discover.ts';
export { detectHazards } from './hazards.ts';
export { extractAppModel } from './ir.ts';
export { emitTlaTs } from './emit-tla-ts.ts';
export { formatFinding, printReport } from './report.ts';

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function sortFindings(findings: HazardFinding[]): HazardFinding[] {
  return [...findings].sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    if (a.line !== b.line) return a.line - b.line;
    return a.hazard.localeCompare(b.hazard);
  });
}

function lifecycleHazard(site: LifecycleSiteKind): HazardKind {
  if (site === 'attach') return 'attach-async-no-cancel';
  if (site === 'onmount') return 'onmount-async-no-cancel';
  return 'effect-async-no-cancel';
}

function hazardOf(slice: FlowSlice): HazardKind {
  if (slice.kind === 'lifecycle-async') return lifecycleHazard(slice.site);
  if (slice.kind === 'stale-write') return 'stale-async-write';
  if (slice.kind === 'stale-nav') return 'kit-stale-load';
  return 'form-half-apply';
}

function messageOf(slice: FlowSlice, invariant: string): string {
  if (slice.kind === 'lifecycle-async') {
    return `${slice.site} starts async work that can finish after teardown (${invariant})`;
  }
  if (slice.kind === 'stale-write') {
    return `async writer can overwrite a concurrent edit of ${slice.cell} (${invariant})`;
  }
  if (slice.kind === 'stale-nav') {
    return `load can apply after a newer navigation (${invariant})`;
  }
  return `async form writes ${slice.watch.join(', ')} without failure compensation (${invariant})`;
}

async function checkSlice(slice: FlowSlice): Promise<HazardFinding> {
  const invariant = invariantOf(slice);
  let source = '';
  try {
    source = emitTlaTs(slice);
  } catch (error) {
    return {
      file: slice.file,
      line: slice.line,
      hazard: hazardOf(slice),
      contract: invariant,
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'extract failed',
      evidence: error instanceof Error ? error.message : String(error),
      engine: 'tla-ts'
    };
  }
  const result = await runTlaTs(
    source,
    `${slice.kind}-${slice.file.replace(/[^a-zA-Z0-9._-]+/g, '_')}-${slice.line}.tla.ts`
  );
  const bounds = {
    maxGen: slice.bounds.maxGen,
    maxInflight: slice.bounds.maxInflight,
    maxNav: slice.bounds.maxNav
  };
  const base: HazardFinding = {
    file: slice.file,
    line: slice.line,
    hazard: hazardOf(slice),
    contract: invariant,
    verdict: 'NEEDS_RUNTIME_CHECK',
    message: messageOf(slice, invariant),
    engine: 'tla-ts',
    bounds
  };
  const toolText = `${result.message ?? ''} ${result.name ?? ''}`;
  const toolFailure = /ReferenceError:|is not defined|undeclared/i.test(toolText);
  if (result.status === 'ok') {
    return {
      ...base,
      verdict: 'VERIFIED_AT_BOUNDS',
      message: `${invariant} held at bounds`,
      evidence: `tla-ts: ${invariant} held at maxGen=${bounds.maxGen} maxInflight=${bounds.maxInflight} maxNav=${bounds.maxNav}`
    };
  }
  if (result.status === 'violation' && !toolFailure) {
    const traceText = formatTrace(result.trace);
    return {
      ...base,
      contract: result.name ?? invariant,
      trace: result.trace,
      evidence: traceText ? `tla-ts trace: ${traceText}` : `tla-ts: ${result.name ?? invariant} violated`
    };
  }
  return {
    ...base,
    message: toolFailure ? 'extract failed' : `tla-ts check failed: ${invariant}`,
    evidence: result.message ?? 'tla-ts error'
  };
}

export async function verifyRepo(
  path: string
): Promise<{ findings: HazardFinding[]; exit: number; filesScanned: number }> {
  const root = resolve(path);
  if (!isDirectory(root)) return { findings: [], exit: 1, filesScanned: 0 };
  let files: ReturnType<typeof discoverRepo> = [];
  try {
    files = discoverRepo(root);
  } catch (error) {
    return {
      findings: [
        {
          file: root,
          line: 1,
          hazard: 'effect-async-no-cancel',
          contract: 'noLateAfterDestroy',
          verdict: 'NEEDS_RUNTIME_CHECK',
          message: 'extract failed',
          evidence: error instanceof Error ? error.message : String(error),
          engine: 'tla-ts'
        }
      ],
      exit: 0,
      filesScanned: 0
    };
  }
  let detected: HazardFinding[] = [];
  try {
    detected = detectHazards(files);
  } catch {
    detected = [];
  }
  try {
    const model = extractAppModel(files);
    for (const error of model.errors) {
      const match = /^(.+):(\d+):\s*(.*)$/.exec(error);
      detected.push({
        file: match?.[1] ?? files[0]?.file ?? root,
        line: match ? Number(match[2]) : 1,
        hazard: 'effect-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'extract failed',
        evidence: match?.[3] ?? error,
        engine: 'tla-ts'
      });
    }
    for (const slice of slicesOf(model)) {
      detected.push(await checkSlice(slice));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const match = /^(.+\.(?:svelte|svelte\.[jt]s|[jt]s)):\d+/.exec(message);
    detected.push({
      file: match?.[1] ?? files[0]?.file ?? root,
      line: 1,
      hazard: 'effect-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'extract failed',
      evidence: message,
      engine: 'tla-ts'
    });
  }
  const skipConfirm = (finding: HazardFinding): boolean =>
    finding.message === 'extract failed' ||
    (finding.message.startsWith('tla-ts check failed') && finding.evidence !== 'tla-ts timeout');
  const verified = detected.filter((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS' || skipConfirm(finding));
  const pending = detected.filter((finding) => finding.verdict !== 'VERIFIED_AT_BOUNDS' && !skipConfirm(finding));
  let findings: HazardFinding[] = [];
  try {
    findings = sortFindings([...(await confirmFindings(root, files, pending)), ...verified]);
  } catch {
    findings = sortFindings(detected);
  }
  const exit = findings.some((finding) => finding.verdict === 'CONFIRMED_BUG') ? 1 : 0;
  return { findings, exit, filesScanned: files.length };
}
