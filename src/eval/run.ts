import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { extractPatterns, isCheckout, type ExtractedPattern } from './extract.ts';
import { executeRepo, type ExecuteResult } from './execute.ts';
import { repoRoot } from '../models.ts';

export type RepoResult = {
  repo: string;
  status: 'ok' | 'skipped' | 'error';
  reason?: string;
  patterns: ExtractedPattern[];
  executed: ExecuteResult[];
};

const DEFAULT_REPOS = [
  'https://github.com/quang-design/quang.design',
  'https://github.com/quang-design/bluesky-client',
  'https://github.com/quang-design/how-to-pass-reactive-props-to-a-svelte-app'
];

function parseArgs(argv: string[]): { repos: string[]; cacheDir: string } {
  const repos: string[] = [];
  let cacheDir = join(repoRoot(), 'evals', '.cache');
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--repo') {
      const value = argv[i + 1];
      if (value) repos.push(value);
      i += 1;
      continue;
    }
    if (arg === '--cache-dir') {
      const value = argv[i + 1];
      if (value) cacheDir = resolve(value);
      i += 1;
    }
  }
  return { repos, cacheDir };
}

function cacheName(repo: string): string {
  return repo.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'repo';
}

function ensureCheckout(repo: string, cacheDir: string): { path?: string; status: RepoResult['status']; reason?: string } {
  if (!repo.includes('://') && !repo.startsWith('git@')) {
    const local = resolve(repo);
    if (!isCheckout(local)) return { status: 'skipped', reason: 'local path missing' };
    return { path: local, status: 'ok' };
  }
  const dest = join(cacheDir, cacheName(repo));
  if (isCheckout(dest)) return { path: dest, status: 'ok' };
  mkdirSync(cacheDir, { recursive: true });
  const cloned = spawnSync('git', ['clone', '--depth', '1', repo, dest], { encoding: 'utf8' });
  if (cloned.status !== 0) {
    return { status: 'error', reason: cloned.stderr.trim() || 'clone failed' };
  }
  return { path: dest, status: 'ok' };
}

function printTable(results: RepoResult[]): void {
  console.log('| repo | file | class | features | notes |');
  console.log('| --- | --- | --- | --- | --- |');
  for (const result of results) {
    if (result.status !== 'ok') {
      console.log(`| ${result.repo} |  | ${result.status} |  | ${result.reason ?? ''} |`);
      continue;
    }
    for (const executed of result.executed) {
      console.log(
        `| ${basename(result.repo)} | ${executed.file} | ${executed.status} |  | ${executed.notes.replace(/\|/g, '/')} |`
      );
    }
    if (result.patterns.length === 0 && result.executed.length === 0) {
      console.log(`| ${result.repo} |  | skipped |  | no rune files |`);
      continue;
    }
    for (const pattern of result.patterns) {
      console.log(
        `| ${basename(result.repo)} | ${pattern.file} | ${pattern.classification} | ${pattern.features.join(', ')} | ${pattern.notes} |`
      );
    }
  }
}

export async function runEval(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  const repos = parsed.repos.length > 0 ? parsed.repos : DEFAULT_REPOS;
  const cacheDir = parsed.cacheDir;
  mkdirSync(cacheDir, { recursive: true });
  const results: RepoResult[] = [];
  for (const repo of repos) {
    const checkout = ensureCheckout(repo, cacheDir);
    if (checkout.status !== 'ok' || checkout.path === undefined) {
      results.push({
        repo,
        status: checkout.status,
        patterns: [],
        executed: [],
        ...(checkout.reason === undefined ? {} : { reason: checkout.reason })
      });
      continue;
    }
    results.push({
      repo,
      status: 'ok',
      patterns: extractPatterns(checkout.path),
      executed: await executeRepo(checkout.path)
    });
  }
  writeFileSync(join(cacheDir, 'results.json'), JSON.stringify({ results }, null, 2) + '\n');
  printTable(results);
  return results.some((result) => result.status === 'error') ? 1 : 0;
}

const entry = process.argv[1] ?? '';
if (entry.endsWith('eval/run.ts') || entry.endsWith('eval/run.js') || entry.endsWith('evals/run.mjs')) {
  if (
    !process.execArgv.includes('--conditions=browser') &&
    !(process.env.NODE_OPTIONS ?? '').includes('--conditions=browser')
  ) {
    console.error('eval needs --conditions=browser');
    process.exit(1);
  }
  process.exit(await runEval(process.argv.slice(2)));
}
