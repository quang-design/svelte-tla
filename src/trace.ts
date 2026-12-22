import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckVerdict, ModelFamily, TraceStep, TraceValue } from './types.ts';

const ACTION_WORDS: Record<string, string> = {
  Write: 'write $state',
  WriteNaN: 'write NaN to $state',
  WriteNegZero: 'write -0 to $state',
  Flush: 'flushSync',
  FlushDeps: 'flushSync',
  ReadDerived: 'read $derived',
  WriteSrc: 'write the $derived source',
  ReadSink: 'read the diamond sink',
  WriteA: 'write diamond source a',
  SetCond: 'write effect condition',
  SetColor: 'write effect color',
  Destroy: 'destroy the effect root',
  WriteIgnored: 'write the untracked value',
  WriteTracked: 'write the tracked value',
  UntrackedRead: 'read createSubscriber outside tracking',
  AddReader: 'tracked read of createSubscriber',
  DropReader: 'drop a createSubscriber reader',
  Microtask: 'createSubscriber stop microtask',
  Update: 'createSubscriber update()',
  Mount: 'mount, then onMount',
  MountAsync: 'mount, then async onMount',
  Unmount: 'unmount, then onMount cleanup',
  QueueTick: 'queue tick',
  ResolveTick: 'tick microtask, then flushSync',
  WriteThrow: 'write a throwing $derived source',
  WriteAlt: 'write the alternate $derived source',
  SetUseAlt: 'switch the $derived branch',
  WriteEqA: 'write the maybe-dirty source',
  ReadEq: 'read the maybe-dirty derived',
  ArmInner: 'arm a state write inside $effect',
  FlushInner: 'flushSync an $effect that writes state',
  ReenterSubscribe: 'subscribe again inside createSubscriber start',
  SetServer: 'run load on the server',
  SetClient: 'run load on the client',
  WriteSource: 'write the load source',
  StartUniversal: 'start universal load',
  StartServer: 'start server load',
  Depends: 'call depends()',
  Fetch: 'fetch during load',
  StartRace: 'start a newer overlapping load',
  FinishStale: 'drop a stale load result',
  FinishLoad: 'commit the current load',
  Invalidate: 'invalidate a dependency',
  InvalidateAll: 'invalidateAll',
  StartA: 'start SSR request A',
  StartB: 'start SSR request B',
  WriteIsoA: 'write request A local state',
  WriteIsoB: 'write request B local state',
  WriteSharedA: 'write module state from request A',
  WriteSharedB: 'write module state from request B',
  ReadIsoA: 'read request A local state',
  ReadIsoB: 'read request B local state',
  ReadSharedA: 'read module state from request A',
  ReadSharedB: 'read module state from request B',
  EndA: 'finish SSR request A',
  EndB: 'finish SSR request B',
  Goto: 'goto',
  Cancel: 'beforeNavigate cancel',
  AsyncCancel: 'async beforeNavigate cancel after await',
  Complete: 'complete navigation and afterNavigate',
  Submit: 'submit a form action',
  Enhance: 'use:enhance fallback update and applyAction',
  Idle: 'return the form model to idle',
  ThrowRedirect: 'throw redirect()',
  ThrowError: 'throw error()',
  CatchSwallow: 'catch redirect or error without rethrowing',
  CatchRethrow: 'catch and rethrow after isRedirect or isHttpError',
  KitHandle: 'SvelteKit handles redirect or error',
  Reset: 'reset control-flow state'
};

export function variableNames(family: ModelFamily): string[] {
  const source = readFileSync(join(family.dir, `${family.module}.tla`), 'utf8');
  const block = source.split('VARIABLES')[1];
  if (block === undefined) return [];
  const body = block.split(/\n(?:[A-Za-z]|vars\b)/)[0] ?? block;
  return body
    .replace(/\\\*[\s\S]*?\*\\/g, '')
    .split(',')
    .map((name) => name.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function namedState(family: ModelFamily, state: TraceStep['state']): Record<string, TraceValue> {
  if (!Array.isArray(state)) return state;
  const names = variableNames(family);
  const named: Record<string, TraceValue> = {};
  for (let i = 0; i < state.length; i += 1) {
    named[names[i] ?? `v${i}`] = state[i] ?? null;
  }
  return named;
}

function actionWord(action: string | undefined): string {
  if (action === undefined || action === '') return 'init';
  const base = action.replace(/\(.*\)$/, '');
  return ACTION_WORDS[base] ?? action;
}

function formatState(state: Record<string, TraceValue>): string {
  return Object.entries(state)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ');
}

export function formatVerdict(family: ModelFamily, verdict: CheckVerdict): string {
  const lines: string[] = [];
  if (verdict.status === 'invariant') {
    lines.push(`${family.id}: invariant ${verdict.name ?? 'failed'} (exit ${verdict.exit})`);
    lines.push('Counterexample:');
    for (const [index, step] of (verdict.trace ?? []).entries()) {
      const state = namedState(family, step.state);
      lines.push(`  ${index}. ${actionWord(step.action)} | ${formatState(state)}`);
    }
    return lines.join('\n');
  }
  if (verdict.status === 'mismatch') {
    lines.push(`${family.id}: conform mismatch (exit ${verdict.exit})`);
    if (verdict.message) lines.push(verdict.message);
    if (verdict.failed) {
      lines.push(
        `Failed step: ${actionWord(verdict.failed.action)} | ${formatState(verdict.failed.state)}`
      );
    }
    for (const near of verdict.nearest ?? []) {
      const diffs = near.differs
        .map((diff) => `${diff.var} observed ${JSON.stringify(diff.observed)} expected ${JSON.stringify(diff.expected)}`)
        .join('; ');
      lines.push(`Nearest ${actionWord(near.action)}: ${diffs}`);
    }
    return lines.join('\n');
  }
  const label = verdict.name ? `${verdict.status} ${verdict.name}` : verdict.status;
  return `${family.id}: ${label} (exit ${verdict.exit})`;
}
