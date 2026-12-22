import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from 'everystate';
import { loadConfig, loadFamily, loadModules } from '../models.ts';
import type { CheckVerdict } from '../types.ts';

export type Mutant = {
  invariant: string;
  find: string;
  replace: string;
};

export function loadMutants(familyId: string): Mutant[] {
  const family = loadFamily(familyId);
  const path = join(family.dir, `${family.module}.mutants.json`);
  return JSON.parse(readFileSync(path, 'utf8')) as Mutant[];
}

export function applyMutant(source: string, mutant: Mutant): string {
  if (!source.includes(mutant.find)) {
    throw new Error(`mutant find missed for ${mutant.invariant}`);
  }
  return source.replace(mutant.find, mutant.replace);
}

export function checkMutant(familyId: string, mutant: Mutant): CheckVerdict {
  const family = loadFamily(familyId);
  const modules = loadModules(family);
  const source = modules[family.module];
  if (source === undefined) throw new Error(`missing ${family.module}`);
  const { result } = check({
    root: family.module,
    modules: { ...modules, [family.module]: applyMutant(source, mutant) },
    config: loadConfig(family)
  });
  if (result.status === 'ok') return { status: 'ok', exit: result.exit };
  if (result.status === 'invariant' || result.status === 'invariant-init') {
    return result.name === undefined
      ? { status: 'invariant', exit: result.exit }
      : { status: 'invariant', name: result.name, exit: result.exit };
  }
  return result.name === undefined
    ? { status: 'error', exit: result.exit }
    : { status: 'error', name: result.name, exit: result.exit };
}
