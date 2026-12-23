import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../models.ts';
import { rewriteRuntimeImports } from '../svelte-target.ts';
import type { TraceObservation } from '../types.ts';

export function runServerTrace(source: string, name: string): TraceObservation[] {
  const dir = join(repoRoot(), '.cache', 'compiled');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const file = join(dir, `${name}-server-run.mjs`);
  writeFileSync(file, rewriteRuntimeImports(source, 'server'));
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  const result = spawnSync('bun', [file], {
    encoding: 'utf8',
    cwd: repoRoot(),
    env
  });
  if (result.status !== 0) {
    throw new Error(`${name} server run failed: ${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout) as TraceObservation[];
}
