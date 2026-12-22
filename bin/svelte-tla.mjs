#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const self = fileURLToPath(import.meta.url);
const browser =
  process.execArgv.includes('--conditions=browser') ||
  (process.env.NODE_OPTIONS ?? '').includes('--conditions=browser');

if (!browser) {
  const result = spawnSync(process.execPath, ['--conditions=browser', self, ...process.argv.slice(2)], {
    stdio: 'inherit'
  });
  process.exit(result.status ?? 1);
}

const dist = join(dirname(self), '..', 'dist', 'cli.js');
if (!existsSync(dist)) {
  console.error('svelte-tla dist/cli.js is missing');
  process.exit(1);
}
await import(pathToFileURL(dist).href);
