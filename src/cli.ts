import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFamily, conformFamily, rejectJavaChecker } from './checker.ts';
import { isFamilyId, loadFamilies, loadFamily, repoRoot } from './models.ts';

function skillPath(): string {
  return join(repoRoot(), 'skills', 'svelte-tla', 'SKILL.md');
}

function printHelp(): void {
  console.log(`svelte-tla check [--only <family>]
svelte-tla conform <family> --trace <file.jsonl>
svelte-tla list
svelte-tla help

Skill: ${skillPath()}`);
}

function parseOnly(argv: string[]): string | undefined {
  const index = argv.indexOf('--only');
  if (index === -1) return undefined;
  return argv[index + 1];
}

function parseTrace(argv: string[]): string | undefined {
  const index = argv.indexOf('--trace');
  if (index === -1) return undefined;
  return argv[index + 1];
}

export function main(argv: string[]): number {
  rejectJavaChecker();
  const [command, ...rest] = argv;
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }
  if (command === 'list') {
    for (const family of loadFamilies()) {
      console.log(`${family.id}: ${family.invariants.join(', ')}`);
    }
    return 0;
  }
  if (command === 'check') {
    const only = parseOnly(rest);
    if (only !== undefined && !isFamilyId(only)) {
      console.error(`unknown family ${only}`);
      return 1;
    }
    const families = only === undefined ? loadFamilies() : [loadFamily(only)];
    let exit = 0;
    for (const family of families) {
      const verdict = checkFamily(family);
      const label = verdict.name ? `${verdict.status} ${verdict.name}` : verdict.status;
      console.log(`${family.id}: ${label} (exit ${verdict.exit})`);
      if (verdict.status !== 'ok') exit = verdict.exit === 0 ? 1 : verdict.exit;
    }
    return exit;
  }
  if (command === 'conform') {
    const familyId = rest[0];
    const tracePath = parseTrace(rest);
    if (familyId === undefined || !isFamilyId(familyId) || tracePath === undefined) {
      console.error('usage: svelte-tla conform <family> --trace <file.jsonl>');
      return 1;
    }
    const verdict = conformFamily(loadFamily(familyId), readFileSync(tracePath, 'utf8'));
    const label = verdict.name ? `${verdict.status} ${verdict.name}` : verdict.status;
    console.log(`${familyId}: ${label} (exit ${verdict.exit})`);
    return verdict.status === 'ok' ? 0 : verdict.exit === 0 ? 1 : verdict.exit;
  }
  console.error(`unknown command ${command}`);
  printHelp();
  return 1;
}

const entry = process.argv[1] ?? '';
if (
  entry.endsWith('cli.ts') ||
  entry.endsWith('cli.js') ||
  entry.endsWith('svelte-tla.mjs') ||
  entry.endsWith('svelte-tla')
) {
  process.exit(main(process.argv.slice(2)));
}
