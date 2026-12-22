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
  'on-mount': 'on-mount'
};

const SUMMARIES: Record<string, string> = {
  state: '$state reads, writes, === equality, NaN bump, batching, and flushSync.',
  derived: 'Lazy $derived, cache hits, and diamond glitch freedom.',
  effect: '$effect.pre before $effect, cleanup order, destroy, and last-run deps.',
  untrack: 'untrack reads do not subscribe; a later tracked run still sees the latest ignored value.',
  'create-subscriber': 'createSubscriber starts on a tracked read and stops after the last reader.',
  'on-mount': 'onMount runs after mount. A returned cleanup runs on unmount.'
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
