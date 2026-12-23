import { afterEach, describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import { repoRoot } from '../src/models.ts';
import {
  configureTargets,
  getSvelteTarget,
  resolveExportFile,
  rewriteRuntimeImports
} from '../src/svelte-target.ts';

describe('svelte-target', () => {
  afterEach(() => {
    delete process.env.SVELTE_TLA_SVELTE_PATH;
    delete process.env.SVELTE_TLA_KIT_PATH;
    configureTargets({});
  });

  it('defaults to the pinned svelte package', () => {
    configureTargets({});
    const target = getSvelteTarget();
    expect(target.source).toBe('pin');
    expect(target.version).toBe('5.59.2');
    expect(resolveExportFile(target, '.', 'client').endsWith('index-client.js')).toBe(true);
  });

  it('rewrites svelte imports for an override path', () => {
    const pin = resolve(repoRoot(), 'node_modules/svelte');
    configureTargets({ sveltePath: pin });
    const target = getSvelteTarget();
    expect(target.source).toBe('path');
    expect(target.version).toBe('5.59.2');
    const rewritten = rewriteRuntimeImports(
      `import 'svelte/internal/init-operations';\nimport { flushSync } from 'svelte';\nimport * as $ from 'svelte/internal/client';\n`,
      'client'
    );
    expect(rewritten.includes("from 'svelte'")).toBe(false);
    expect(rewritten.includes("import 'svelte/")).toBe(false);
    expect(rewritten.includes('index-client.js')).toBe(true);
    expect(rewritten.includes('internal/client')).toBe(true);
    expect(rewritten.includes('init-operations')).toBe(true);
  });
});
