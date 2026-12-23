import { loadFamilies, loadFamily, isFamilyId } from './models.ts';

export type ExplainRecord = {
  key: string;
  family: string;
  summary: string;
  invariants: string[];
};

const API_TO_FAMILY: Record<string, string> = {
  $state: 'state',
  state: 'state',
  $derived: 'derived',
  derived: 'derived',
  $effect: 'effect',
  '$effect.pre': 'effect',
  '$effect.root': 'effect',
  effect: 'effect',
  untrack: 'untrack',
  createSubscriber: 'create-subscriber',
  'create-subscriber': 'create-subscriber',
  onMount: 'on-mount',
  'on-mount': 'on-mount',
  '$state.raw': 'state-raw',
  '$state.snapshot': 'state-raw',
  'state-raw': 'state-raw',
  $props: 'props',
  $bindable: 'props',
  props: 'props',
  onDestroy: 'on-destroy',
  'on-destroy': 'on-destroy',
  getContext: 'context',
  setContext: 'context',
  hasContext: 'context',
  context: 'context',
  '{@attach}': 'attach',
  '@attach': 'attach',
  createAttachmentKey: 'attach',
  attach: 'attach',
  'stale-async-write': 'stale-async-write',
  staleAsyncWrite: 'stale-async-write',
  SvelteMap: 'reactive-builtins',
  SvelteSet: 'reactive-builtins',
  SvelteURL: 'reactive-builtins',
  SvelteDate: 'reactive-builtins',
  'reactive-builtins': 'reactive-builtins',
  compileModule: 'module-state',
  'module-state': 'module-state',
  '.svelte.js': 'module-state',
  '.svelte.ts': 'module-state',
  render: 'ssr',
  'svelte/server': 'ssr',
  ssr: 'ssr',
  '$derived.by': 'derived',
  'kit-load': 'kit-load',
  load: 'kit-load',
  depends: 'kit-load',
  invalidate: 'kit-load',
  invalidateAll: 'kit-load',
  'kit-ssr-isolation': 'kit-ssr-isolation',
  'kit-navigate': 'kit-navigate',
  goto: 'kit-navigate',
  beforeNavigate: 'kit-navigate',
  afterNavigate: 'kit-navigate',
  'kit-forms': 'kit-forms',
  enhance: 'kit-forms',
  'use:enhance': 'kit-forms',
  applyAction: 'kit-forms',
  'kit-control-flow': 'kit-control-flow',
  redirect: 'kit-control-flow',
  error: 'kit-control-flow',
  isRedirect: 'kit-control-flow',
  isHttpError: 'kit-control-flow'
};

const SUMMARIES: Record<string, string> = {
  state: '$state reads, writes, === equality, NaN bump, batching, and flushSync.',
  derived: 'Lazy $derived, cache hits, and diamond glitch freedom.',
  effect: '$effect.pre before $effect, cleanup order, destroy, and last-run deps.',
  untrack: 'untrack reads do not subscribe; a later tracked run still sees the latest ignored value.',
  'create-subscriber': 'createSubscriber starts on a tracked read and stops after the last reader.',
  'on-mount': 'onMount runs after mount. A returned cleanup runs on unmount.',
  'state-raw': '$state.raw skips the proxy. Nested writes stay silent until the binding is replaced. $state.snapshot clones.',
  props: '$props flow down. $bindable writes flow back. A plain prop write stays local until the parent writes.',
  'on-destroy': 'onDestroy runs on unmount after the onMount cleanup.',
  context: 'setContext is visible to descendants. A child setContext overrides the parent for that child.',
  attach: '{@attach} runs inside an effect on mount, reruns after cleanup when deps change, cleans up on unmount, and must cancel async work started in the attachment (including via helpers).',
  'stale-async-write': 'A late async completion must not write editable $state after a concurrent user edit; use a generation token or editing gate.',
  'reactive-builtins': 'SvelteMap, SvelteSet, SvelteURL, and SvelteDate mutations retrigger readers.',
  'module-state': 'compileModule makes module $state and class field $state reactive across readers.',
  ssr: 'render() skips $effect and onMount. onDestroy runs. Module $state leaks across renders.',
  'kit-load': 'Universal vs server load, depends, invalidate, invalidateAll, and stale overlapping loads.',
  'kit-ssr-isolation': 'Concurrent SSR requests must not share module-level $state or stores.',
  'kit-navigate': 'goto, beforeNavigate cancel, the async cancel trap, afterNavigate, and $app/state.',
  'kit-forms': 'Form actions with use:enhance, invalidateAll, and applyAction ordering.',
  'kit-control-flow': 'redirect and error throw. A catch that does not rethrow hides them from SvelteKit.'
};

export function explainKey(key: string): ExplainRecord | undefined {
  const familyId = API_TO_FAMILY[key] ?? (isFamilyId(key) ? key : undefined);
  if (familyId === undefined || !isFamilyId(familyId)) return undefined;
  const family = loadFamily(familyId);
  return {
    key,
    family: family.id,
    summary: SUMMARIES[family.id] ?? family.id,
    invariants: family.invariants
  };
}

export function findRecords(query?: string): ExplainRecord[] {
  const records = loadFamilies().map((family) => ({
    key: family.id,
    family: family.id,
    summary: SUMMARIES[family.id] ?? family.id,
    invariants: family.invariants
  }));
  if (query === undefined || query === '') return records;
  const needle = query.toLowerCase();
  const extra = Object.entries(API_TO_FAMILY)
    .filter(([api, family]) => api.toLowerCase().includes(needle) || family.includes(needle))
    .map(([api]) => explainKey(api))
    .filter((record): record is ExplainRecord => record !== undefined);
  const seen = new Set<string>();
  const out: ExplainRecord[] = [];
  for (const record of [...records.filter((item) => item.family.includes(needle) || item.summary.toLowerCase().includes(needle)), ...extra]) {
    const id = `${record.key}:${record.family}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(record);
  }
  return out;
}
