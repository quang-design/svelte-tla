import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { executeRepo } from '../src/eval/execute.ts';
import { createCompiler } from '../src/eval/compile-repo.ts';
import { ensureDom, loadSvelte } from '../src/harness/runtime.ts';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'svelte-tla-compile-'));
  for (const [rel, source] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, source);
  }
  return root;
}

describe('executeRepo', () => {
  it('mounts a named quang.design-style file from a local checkout', async () => {
    const root = mkdtempSync(join(tmpdir(), 'svelte-tla-exec-'));
    mkdirSync(join(root, 'src/routes/engineer/telescopic'), { recursive: true });
    writeFileSync(
      join(root, 'src/routes/engineer/telescopic/editable-text.svelte'),
      `<script>
        let { text } = $props();
      </script>
      <p>{text}</p>`
    );
    const namedRoot = join(root, 'quang.design');
    mkdirSync(join(namedRoot, 'src/routes/engineer/minesweeper'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/lib/components/markdown'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/lib/components/shared'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/routes/engineer/telescopic'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/routes/engineer/microscopic'), { recursive: true });
    mkdirSync(join(namedRoot, 'src/lib/components/layout'), { recursive: true });
    const stubs: Record<string, string> = {
      'src/routes/engineer/minesweeper/Minesweeper.svelte': `<script>
        let revealed = $state(false);
      </script>
      <button aria-label={revealed ? 'Row 1 column 1, empty' : 'Row 1 column 1, hidden'} onclick={() => revealed = true}>cell</button>`,
      'src/lib/components/markdown/code-block.svelte': `<pre class="shiki">const x = 1</pre>`,
      'src/lib/components/shared/subscribe.svelte': `<input id="subscribe-email" />`,
      'src/routes/engineer/telescopic/editable-text.svelte': `<script>
        let editing = $state(false);
      </script>
      <button onclick={() => editing = true}>{editing ? 'Done' : 'Edit'}</button>
      {#if editing}<div contenteditable="true">hello world</div>{/if}`,
      'src/routes/engineer/microscopic/text-editor.svelte': `<p>hello</p>`,
      'src/lib/components/layout/status-bar.svelte': `<p>22:00:00</p>`
    };
    for (const [file, stub] of Object.entries(stubs)) {
      writeFileSync(join(namedRoot, file), stub);
    }
    const results = await executeRepo(namedRoot);
    expect(results).toHaveLength(6);
    expect(results.every((result) => result.status === 'executed')).toBe(true);
  });

  it('compiles a docs file against a workspace package source export', async () => {
    const root = fixture({
      'packages/widget/package.json': JSON.stringify({
        name: 'widget',
        exports: { '.': { svelte: './dist/index.js' } },
        svelte: './dist/index.js'
      }),
      'packages/widget/src/lib/index.ts': `export { default as Banner } from './Banner.svelte';\n`,
      'packages/widget/src/lib/Banner.svelte': `<script>
  let { label = 'widget' } = $props();
</script>
<p data-banner={label}>{label}</p>`,
      'sites/docs/package.json': JSON.stringify({ name: 'docs' }),
      'sites/docs/src/lib/demo.svelte': `<script>
  import { Banner } from 'widget';
</script>
<Banner label="from-workspace" />`
    });
    await ensureDom();
    const { mount, unmount, flushSync } = await loadSvelte();
    const href = createCompiler(root).emit(join(root, 'sites/docs/src/lib/demo.svelte'));
    const mod = (await import(href)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target });
    flushSync();
    expect(target.textContent).toContain('from-workspace');
    unmount(instance);
    target.remove();
  });

  it('resolves a tsconfig path alias to local source', async () => {
    const root = fixture({
      'tsconfig.json': JSON.stringify({
        compilerOptions: { paths: { '@demo/*': ['./src/demo/*'] } }
      }),
      'src/demo/label.ts': `export const label = 'aliased';\n`,
      'src/App.svelte': `<script>
  import { label } from '@demo/label';
</script>
<p>{label}</p>`
    });
    await ensureDom();
    const { mount, unmount, flushSync } = await loadSvelte();
    const href = createCompiler(root).emit(join(root, 'src/App.svelte'));
    const mod = (await import(href)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target });
    flushSync();
    expect(target.textContent).toContain('aliased');
    unmount(instance);
    target.remove();
  });

  it('stubs $app/server prerender and $app/environment flags', async () => {
    const root = fixture({
      'src/remote.ts': `import { prerender } from '$app/server';
import { browser, building, dev, version } from '$app/environment';
export const load = prerender(async () => ({ browser, building, dev, version }));
`
    });
    const href = createCompiler(root).emit(join(root, 'src/remote.ts'));
    const mod = (await import(href)) as { load: () => Promise<{ version: string }> };
    const value = await mod.load();
    expect(value.version).toBe('eval');
  });

  it('stubs unknown package named exports as callable noops and constructible classes', async () => {
    const root = fixture({
      'src/use.ts': `import { useEventListener, Debounced } from 'missing-runed';
export function start() { useEventListener(); }
export const delayed = new Debounced();
`
    });
    const href = createCompiler(root).emit(join(root, 'src/use.ts'));
    const mod = (await import(href)) as { start: () => void; delayed: object };
    expect(() => mod.start()).not.toThrow();
    expect(mod.delayed).toBeDefined();
  });

  it('stubs three REVISION as a string', async () => {
    const root = fixture({
      'src/revision.ts': `import { REVISION } from 'three';
export const normalized = REVISION.replace('dev', '');
`,
      'src/ns.ts': `import * as THREE from 'three';
export const normalized = THREE.REVISION.replace('dev', '');
`
    });
    const compiler = createCompiler(root);
    const named = (await import(compiler.emit(join(root, 'src/revision.ts')))) as { normalized: string };
    const ns = (await import(compiler.emit(join(root, 'src/ns.ts')))) as { normalized: string };
    expect(named.normalized).toBe('180');
    expect(ns.normalized).toBe('180');
  });

  it('stubs svelte-toolbelt box with readable and writable current', async () => {
    const root = fixture({
      'src/state.svelte.ts': `import { box } from 'svelte-toolbelt';
export const count = box(1);
export function bump() { count.current += 1; }
`
    });
    const href = createCompiler(root).emit(join(root, 'src/state.svelte.ts'));
    const mod = (await import(href)) as { count: { current: number }; bump: () => void };
    expect(mod.count.current).toBe(1);
    mod.bump();
    expect(mod.count.current).toBe(2);
  });

  it('stubs unknown packages as chainable constructible proxies', async () => {
    const root = fixture({
      'src/chain.ts': `import { z } from 'zod-missing';
import { forceSimulation } from 'd3-force-missing';
export const optional = z.string().optional();
export const stopped = forceSimulation().stop();
export const built = new (forceSimulation().Node || function Node() {})();
`
    });
    const href = createCompiler(root).emit(join(root, 'src/chain.ts'));
    const mod = (await import(href)) as { optional: unknown; stopped: unknown; built: unknown };
    expect(mod.optional).toBeDefined();
    expect(mod.stopped).toBeDefined();
    expect(mod.built).toBeDefined();
  });
});
