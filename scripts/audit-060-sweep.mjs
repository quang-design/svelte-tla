#!/usr/bin/env bun
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const REPOS = join(ROOT, 'evals', 'repos');
const OUT = join(ROOT, 'docs', 'audit-060-sweep.json');

const TARGETS = [
  { name: 'svelte', url: 'https://github.com/sveltejs/svelte.git', verifyPath: '.' },
  { name: 'kit', url: 'https://github.com/sveltejs/kit.git', verifyPath: '.' },
  { name: 'svelte.dev', url: 'https://github.com/sveltejs/svelte.dev.git', verifyPath: '.' },
  { name: 'cli', url: 'https://github.com/sveltejs/cli.git', verifyPath: '.' },
  { name: 'ai-tools', url: 'https://github.com/sveltejs/ai-tools.git', verifyPath: '.', note: 'sveltejs MCP (ai-tools)' },
  { name: 'vite-plugin-svelte', url: 'https://github.com/sveltejs/vite-plugin-svelte.git', verifyPath: '.' },
  { name: 'language-tools', url: 'https://github.com/sveltejs/language-tools.git', verifyPath: '.' },
  { name: 'flowbite-svelte', url: 'https://github.com/themesberg/flowbite-svelte.git', verifyPath: '.' },
  { name: 'svelte-dnd-action', url: 'https://github.com/isaacHagoel/svelte-dnd-action.git', verifyPath: '.' },
  { name: 'svelte-ux', url: 'https://github.com/techniq/svelte-ux.git', verifyPath: '.' },
  { name: 'lucide', url: 'https://github.com/lucide-icons/lucide.git', verifyPath: 'packages/svelte' },
  { name: 'open-webui', url: 'https://github.com/open-webui/open-webui.git', verifyPath: '.' }
];

function clone(name, url) {
  const dest = join(REPOS, name);
  if (existsSync(join(dest, '.git'))) return { dest, cloned: false };
  mkdirSync(REPOS, { recursive: true });
  const r = spawnSync('git', ['clone', '--depth', '1', url, dest], {
    encoding: 'utf8',
    cwd: ROOT
  });
  if (r.status !== 0) throw new Error(`clone ${name}: ${r.stderr || r.stdout}`);
  return { dest, cloned: true };
}

function sha(dest) {
  const r = spawnSync('git', ['-C', dest, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.stdout.trim();
}

function countVerdicts(findings) {
  const counts = {
    CONFIRMED_BUG: 0,
    NEEDS_RUNTIME_CHECK: 0,
    FALSE_POSITIVE_RULED_OUT: 0,
    VERIFIED_AT_BOUNDS: 0,
    OUT_OF_SCOPE: 0
  };
  for (const f of findings) {
    if (f.verdict in counts) counts[f.verdict] += 1;
  }
  return counts;
}

function verify(repoPath) {
  const outFile = join(ROOT, 'docs', `.audit-tmp-${basename(repoPath)}.json`);
  const r = spawnSync(
    'bun',
    ['--conditions=browser', 'src/cli.ts', 'verify', '--repo', repoPath, '--json'],
    { encoding: 'utf8', cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }
  );
  const stdout = r.stdout || '';
  const stderr = r.stderr || '';
  try {
    writeFileSync(outFile, stdout);
  } catch {
    /* ignore */
  }
  let report;
  try {
    const start = stdout.indexOf('{');
    report = JSON.parse(start === -1 ? stdout : stdout.slice(start));
  } catch (err) {
    return {
      crash: true,
      exit: r.status ?? 1,
      error: String(err),
      stderr: stderr.slice(0, 2000),
      stdout: stdout.slice(0, 500),
      findings: [],
      filesScanned: 0
    };
  }
  return {
    crash: false,
    exit: r.status ?? report.exit ?? 0,
    findings: report.findings ?? [],
    filesScanned: report.filesScanned ?? 0,
    stderr: stderr.slice(0, 500)
  };
}

function conformanceSvelte(sveltePkg) {
  const r = spawnSync(
    'bun',
    [
      '--conditions=browser',
      'src/cli.ts',
      'conformance',
      '--svelte-path',
      sveltePkg,
      '--seed',
      '1',
      '--json'
    ],
    { encoding: 'utf8', cwd: ROOT, maxBuffer: 16 * 1024 * 1024 }
  );
  try {
    const start = (r.stdout || '').indexOf('{');
    const report = JSON.parse(start === -1 ? r.stdout : r.stdout.slice(start));
    return { exit: r.status ?? report.exit, report };
  } catch (err) {
    return { exit: r.status ?? 1, error: String(err), stdout: (r.stdout || '').slice(0, 1500) };
  }
}

const rows = [];
const only = process.argv.slice(2);
const targets = only.length ? TARGETS.filter((t) => only.includes(t.name)) : TARGETS;

for (const target of targets) {
  console.error(`sweep ${target.name}...`);
  let dest;
  try {
    ({ dest } = clone(target.name, target.url));
  } catch (err) {
    rows.push({
      repo: target.name,
      url: target.url,
      error: String(err),
      crash: true
    });
    continue;
  }
  const commit = sha(dest);
  const verifyRoot = join(dest, target.verifyPath);
  if (!existsSync(verifyRoot)) {
    rows.push({
      repo: target.name,
      sha: commit,
      error: `missing verify path ${target.verifyPath}`,
      crash: true
    });
    continue;
  }
  const result = verify(verifyRoot);
  const counts = countVerdicts(result.findings);
  const confirmed = (result.findings || []).filter((f) => f.verdict === 'CONFIRMED_BUG');
  const row = {
    repo: target.name,
    url: target.url,
    note: target.note,
    sha: commit,
    verifyPath: target.verifyPath,
    filesScanned: result.filesScanned,
    exit: result.exit,
    crash: result.crash,
    error: result.error,
    ...counts,
    confirmed,
    needs: (result.findings || []).filter((f) => f.verdict === 'NEEDS_RUNTIME_CHECK').map((f) => ({
      file: f.file,
      line: f.line,
      hazard: f.hazard,
      message: f.message
    }))
  };
  if (target.name === 'svelte') {
    const pkg = join(dest, 'packages/svelte');
    row.conformance = conformanceSvelte(pkg);
  }
  rows.push(row);
  console.error(
    `  ${target.name} files=${row.filesScanned} C=${counts.CONFIRMED_BUG} N=${counts.NEEDS_RUNTIME_CHECK} FP=${counts.FALSE_POSITIVE_RULED_OUT} crash=${row.crash}`
  );
}

writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), rows }, null, 2) + '\n');
console.log(OUT);
console.log(JSON.stringify(rows.map((r) => ({
  repo: r.repo,
  sha: r.sha,
  files: r.filesScanned,
  C: r.CONFIRMED_BUG,
  N: r.NEEDS_RUNTIME_CHECK,
  FP: r.FALSE_POSITIVE_RULED_OUT,
  crash: r.crash
})), null, 2));
