import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type PatternClass = 'supported' | 'unsupported' | 'skipped';

export type ExtractedPattern = {
  file: string;
  features: string[];
  classification: PatternClass;
  notes: string;
};

const FEATURES: Array<{ name: string; test: RegExp }> = [
  { name: '$state', test: /\$state\b/ },
  { name: '$derived', test: /\$derived\b/ },
  { name: '$effect', test: /\$effect\b/ },
  { name: 'untrack', test: /\buntrack\s*\(/ },
  { name: 'createSubscriber', test: /\bcreateSubscriber\s*\(/ }
];

const UNSUPPORTED: Array<{ name: string; test: RegExp }> = [
  { name: 'async', test: /\basync\b|\bawait\b/ },
  { name: 'onMount', test: /\bonMount\s*\(/ },
  { name: 'ssr', test: /svelte\/server|hydratable|hydrat/ },
  { name: 'kit', test: /\$app\/|@sveltejs\/kit|\$lib\/|\$types/ },
  { name: 'pending', test: /\$effect\.pending\b/ },
  { name: 'attachments', test: /svelte\/attachments|@attach\b/ },
  { name: 'dom', test: /\bmount\s*\(|\bdocument\.|\bwindow\.|\bsetTimeout\s*\(/ }
];

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, acc);
    else if (/\.svelte(\.(js|ts))?$/.test(entry.name) || /\.(js|ts)$/.test(entry.name)) acc.push(path);
  }
  return acc;
}

export function extractPatterns(root: string): ExtractedPattern[] {
  const files = walk(root);
  const found: ExtractedPattern[] = [];
  for (const file of files) {
    let source = '';
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      found.push({
        file: relative(root, file),
        features: [],
        classification: 'skipped',
        notes: 'unreadable'
      });
      continue;
    }
    const features = FEATURES.filter((feature) => feature.test.test(source)).map((feature) => feature.name);
    if (features.length === 0) continue;
    const blockers = UNSUPPORTED.filter((item) => item.test.test(source)).map((item) => item.name);
    if (blockers.length > 0) {
      found.push({
        file: relative(root, file),
        features,
        classification: 'unsupported',
        notes: blockers.join(', ')
      });
      continue;
    }
    found.push({
      file: relative(root, file),
      features,
      classification: 'supported',
      notes: heuristic(source, features)
    });
  }
  return found;
}

function heuristic(source: string, features: string[]): string {
  if (features.includes('$derived') && /\$derived[\s\S]{0,80}\$state/.test(source) && /=\s*\$state/.test(source)) {
    return 'modeled runes; derived sits next to state writes';
  }
  if (features.includes('untrack') && !features.includes('$effect') && !features.includes('$derived')) {
    return 'untrack without a tracked reader in this file';
  }
  return 'modeled runes';
}

export function isCheckout(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
