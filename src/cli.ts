import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkFamily, conformFamily, rejectJavaChecker } from './checker.ts';
import { printConformance, runConformance } from './conformance.ts';
import { explainKey, findRecords } from './explain.ts';
import { isFamilyId, loadFamilies, loadFamily, repoRoot } from './models.ts';
import { configureTargets } from './svelte-target.ts';
import { formatVerdict } from './trace.ts';
import { printReport } from './verify/report.ts';
import { verifyRepo } from './verify/index.ts';

function skillPath(): string {
  return join(repoRoot(), 'skills', 'svelte-tla', 'SKILL.md');
}

function printHelp(): void {
  console.log(`svelte-tla help
svelte-tla list
svelte-tla find [query]
svelte-tla explain <family-or-api>
svelte-tla check [--only <family>]
svelte-tla conform <family> --trace <file.jsonl>
svelte-tla conformance [--svelte-path <dir>] [--kit-path <dir>] [--only <family>] [--seed <n>] [--json]
svelte-tla verify --repo <path> [--svelte-path <dir>] [--json]

Skill: ${skillPath()}`);
}

function parseFlag(argv: string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  return argv[index + 1];
}

function parseNumberFlag(argv: string[], flag: string): number | undefined {
  const raw = parseFlag(argv, flag);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${flag} needs an integer`);
  return n;
}

function printCheck(familyId: string, verdict: ReturnType<typeof checkFamily>): number {
  const family = loadFamily(familyId);
  if (verdict.status === 'ok') {
    console.log(`${family.id}: ok (exit ${verdict.exit})`);
    return 0;
  }
  console.log(formatVerdict(family, verdict));
  return verdict.exit === 0 ? 1 : verdict.exit;
}

function browserReady(): boolean {
  return (
    process.execArgv.includes('--conditions=browser') ||
    (process.env.NODE_OPTIONS ?? '').includes('--conditions=browser')
  );
}

export async function main(argv: string[]): Promise<number> {
  rejectJavaChecker();
  const [command, ...rest] = argv;
  if (command === undefined || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }
  if (command === 'list' || command === 'find') {
    const query = command === 'find' ? rest[0] : undefined;
    const records = command === 'find' ? findRecords(query) : findRecords();
    if (records.length === 0) {
      console.error(`no families match ${query ?? ''}`);
      return 1;
    }
    for (const record of records) {
      if (command === 'list') console.log(`${record.family}: ${record.invariants.join(', ')}`);
      else console.log(`${record.key} -> ${record.family}: ${record.summary}`);
    }
    return 0;
  }
  if (command === 'explain') {
    const key = rest[0];
    if (key === undefined) {
      console.error('usage: svelte-tla explain <family-or-api>');
      return 1;
    }
    const record = explainKey(key);
    if (record === undefined) {
      console.error(`unknown key ${key}`);
      return 1;
    }
    console.log(`${record.key} -> ${record.family}`);
    console.log(record.summary);
    console.log(`invariants: ${record.invariants.join(', ')}`);
    console.log(`checked at bounds in models/${record.family}/`);
    return 0;
  }
  if (command === 'check') {
    const only = parseFlag(rest, '--only');
    if (only !== undefined && !isFamilyId(only)) {
      console.error(`unknown family ${only}`);
      return 1;
    }
    const families = only === undefined ? loadFamilies() : [loadFamily(only)];
    let exit = 0;
    for (const family of families) {
      const code = printCheck(family.id, checkFamily(family));
      if (code !== 0) exit = code;
    }
    return exit;
  }
  if (command === 'conform') {
    const familyId = rest[0];
    const tracePath = parseFlag(rest, '--trace');
    if (familyId === undefined || !isFamilyId(familyId) || tracePath === undefined) {
      console.error('usage: svelte-tla conform <family> --trace <file.jsonl>');
      return 1;
    }
    return printCheck(familyId, conformFamily(loadFamily(familyId), readFileSync(tracePath, 'utf8')));
  }
  if (command === 'conformance') {
    if (!browserReady()) {
      console.error('svelte-tla conformance needs --conditions=browser');
      return 1;
    }
    try {
      const opts: Parameters<typeof runConformance>[0] = {
        json: rest.includes('--json')
      };
      const sveltePath = parseFlag(rest, '--svelte-path');
      const kitPath = parseFlag(rest, '--kit-path');
      const only = parseFlag(rest, '--only');
      const seed = parseNumberFlag(rest, '--seed');
      if (sveltePath !== undefined) opts.sveltePath = sveltePath;
      if (kitPath !== undefined) opts.kitPath = kitPath;
      if (only !== undefined) opts.only = only;
      if (seed !== undefined) opts.seed = seed;
      const report = await runConformance(opts);
      printConformance(report, rest.includes('--json'));
      return report.exit;
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }
  if (command === 'verify') {
    const repo = parseFlag(rest, '--repo');
    if (repo === undefined) {
      console.error('usage: svelte-tla verify --repo <path> [--svelte-path <dir>] [--json]');
      return 1;
    }
    if (!browserReady()) {
      console.error('svelte-tla verify needs --conditions=browser');
      return 1;
    }
    try {
      const targets: { sveltePath?: string; kitPath?: string } = {};
      const sveltePath = parseFlag(rest, '--svelte-path');
      const kitPath = parseFlag(rest, '--kit-path');
      if (sveltePath !== undefined) targets.sveltePath = sveltePath;
      if (kitPath !== undefined) targets.kitPath = kitPath;
      configureTargets(targets);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
    const report = await verifyRepo(repo);
    printReport(report, rest.includes('--json'));
    return report.exit;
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
  const code = await main(process.argv.slice(2));
  process.exit(code);
}
