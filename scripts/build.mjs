import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

mkdirSync('dist', { recursive: true });

function build(entry, outfile) {
  const result = spawnSync(
    'bun',
    ['build', entry, '--outfile', outfile, '--target', 'node', '--packages', 'external'],
    { stdio: 'inherit' }
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
}

build('src/cli.ts', 'dist/cli.js');
build('src/index.ts', 'dist/index.js');
build('src/verify/tla-worker.ts', 'dist/tla-worker.js');
