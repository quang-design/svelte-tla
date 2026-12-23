import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelFamily } from './types.ts';

const requireFromHere = createRequire(import.meta.url);

export function resolvePackageRoot(name: string): string {
  if (name === 'svelte') {
    const path = process.env.SVELTE_TLA_SVELTE_PATH?.trim();
    if (path) {
      const abs = path.startsWith('/') ? path : join(process.cwd(), path);
      if (existsSync(join(abs, 'package.json'))) return abs;
    }
  }
  if (name === '@sveltejs/kit') {
    const path = process.env.SVELTE_TLA_KIT_PATH?.trim();
    if (path) {
      const abs = path.startsWith('/') ? path : join(process.cwd(), path);
      if (existsSync(join(abs, 'package.json'))) return abs;
    }
  }
  const nested = join(repoRoot(), 'node_modules', name);
  if (existsSync(join(nested, 'package.json'))) return nested;
  try {
    return dirname(requireFromHere.resolve(`${name}/package.json`));
  } catch {
    return nested;
  }
}

export function resolvePackageFile(name: string, ...parts: string[]): string {
  return join(resolvePackageRoot(name), ...parts);
}

export const FAMILY_IDS = [
  'state',
  'derived',
  'effect',
  'untrack',
  'create-subscriber',
  'on-mount',
  'state-raw',
  'props',
  'on-destroy',
  'context',
  'attach',
  'stale-async-write',
  'reactive-builtins',
  'module-state',
  'ssr',
  'kit-load',
  'kit-ssr-isolation',
  'kit-navigate',
  'kit-forms',
  'kit-control-flow'
] as const;

export type FamilyId = (typeof FAMILY_IDS)[number];

export function repoRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

export function modelsRoot(): string {
  return join(repoRoot(), 'models');
}

function moduleName(id: string): string {
  return id
    .split('-')
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join('');
}

function parseInvariants(cfg: string): string[] {
  const names: string[] = [];
  for (const raw of cfg.split('\n')) {
    const line = raw.replace(/\\\*.*$/, '').trim();
    const match = /^(?:INVARIANTS?)\s+(.+)$/.exec(line);
    if (!match?.[1]) continue;
    for (const name of match[1].trim().split(/\s+/)) {
      if (name) names.push(name);
    }
  }
  return names;
}

export function loadFamily(id: string): ModelFamily {
  const dir = join(modelsRoot(), id);
  const module = moduleName(id);
  const cfgPath = join(dir, `${module}.cfg`);
  const cfg = readFileSync(cfgPath, 'utf8');
  return {
    id,
    dir,
    module,
    cfg: cfgPath,
    invariants: parseInvariants(cfg)
  };
}

export function loadFamilies(): ModelFamily[] {
  const present = new Set(readdirSync(modelsRoot(), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name));
  return FAMILY_IDS.filter((id) => present.has(id)).map((id) => loadFamily(id));
}

export function loadModules(family: ModelFamily): Record<string, string> {
  const modules: Record<string, string> = {};
  for (const entry of readdirSync(family.dir)) {
    if (!entry.endsWith('.tla')) continue;
    const name = entry.slice(0, -4);
    modules[name] = readFileSync(join(family.dir, entry), 'utf8');
  }
  if (!modules[family.module]) {
    throw new Error(`missing module ${family.module} in ${family.dir}`);
  }
  return modules;
}

export function loadConfig(family: ModelFamily): string {
  return readFileSync(family.cfg, 'utf8');
}

export function isFamilyId(id: string): id is FamilyId {
  return (FAMILY_IDS as readonly string[]).includes(id);
}
