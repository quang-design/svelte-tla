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
});
