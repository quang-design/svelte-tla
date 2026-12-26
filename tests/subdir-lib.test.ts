import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { createCompiler } from '../src/eval/compile-repo.ts';
import { discoverRepo } from '../src/verify/discover.ts';
import { extractAppModel } from '../src/verify/ir.ts';
import { verifyRepo } from '../src/verify/index.ts';
import type { HazardFinding, HazardKind } from '../src/types.ts';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'svelte-tla-subdir-lib-'));
  for (const [rel, source] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, source);
  }
  return root;
}

function ofHazard(findings: HazardFinding[], hazard: HazardKind): HazardFinding[] {
  return findings.filter((finding) => finding.hazard === hazard);
}

describe('subdir $lib compiler and extract', () => {
  it('rewrites $lib imports when createCompiler is given a subdirectory', () => {
    const root = fixture({
      'svelte.config.js': 'export default {};\n',
      'src/lib/label.ts': `export const label = 'from-lib';\n`,
      'src/lib/components/common/Slide.svelte': `<script>
  import { label } from '$lib/label';
</script>
<p>{label}</p>`
    });
    const sub = join(root, 'src/lib/components/common');
    const file = join(sub, 'Slide.svelte');
    const source = readFileSync(file, 'utf8');
    const rewritten = createCompiler(sub).rewrite(file, source);
    expect(rewritten).not.toContain("'$lib/label'");
    expect(rewritten).not.toContain('"$lib/label"');
    expect(rewritten).toMatch(/label/);
  });

  it('extracts $lib imports from a nested repo without hanging', () => {
    const root = fixture({
      'svelte.config.js': 'export default {};\n',
      'src/lib/stores.ts': `import { writable } from 'svelte/store';
export const user = writable({ role: 'user' });
`,
      'src/lib/helpers.ts': `export function delay() { return Promise.resolve(); }
`,
      'src/lib/components/common/Host.svelte': `<script>
  import { onMount } from 'svelte';
  import { user } from '$lib/stores';
  import { delay } from '$lib/helpers';
  let n = $state(0);
  onMount(async () => {
    await delay();
    if ($user.role === 'admin') n = 1;
  });
</script>
<p>{n}</p>`,
      'src/lib/components/common/Peer.svelte': `<script>
  import { user } from '$lib/stores';
  import { delay } from '$lib/helpers';
  let n = $state(0);
  async function load() {
    await delay();
    n = $user.role === 'admin' ? 1 : 2;
  }
  function edit() {
    n = 3;
  }
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{n}</p>`
    });
    const sub = join(root, 'src/lib/components/common');
    const files = discoverRepo(sub);
    expect(files.map((file) => file.file).sort()).toEqual(['Host.svelte', 'Peer.svelte']);
    const started = Date.now();
    const model = extractAppModel(files);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(model.errors).toEqual([]);
    expect(model.flows.some((flow) => flow.kind === 'lifecycle-async')).toBe(true);
  });

  it('does not cache a failed emit so a fixed file can compile', () => {
    const root = fixture({
      'src/Broken.svelte': `<script>
  let x = $state(
</script>
<p>{x}</p>`
    });
    const abs = join(root, 'src/Broken.svelte');
    const compiler = createCompiler(root);
    expect(() => compiler.emit(abs)).toThrow();
    writeFileSync(
      abs,
      `<script>
  let x = $state(0);
</script>
<p>{x}</p>`
    );
    const href = compiler.emit(abs);
    expect(href).toMatch(/\.js$/);
  });

  it('breaks circular imports without overflowing the stack', () => {
    const root = fixture({
      'src/a.ts': `import { b } from './b.ts';\nexport const a = () => b;\n`,
      'src/b.ts': `import { a } from './a.ts';\nexport const b = () => a;\n`
    });
    const compiler = createCompiler(root);
    const href = compiler.emit(join(root, 'src/a.ts'));
    expect(href).toMatch(/\.js$/);
  });

  it('verifies a nested --repo subdir that imports $lib', async () => {
    const root = fixture({
      'svelte.config.js': 'export default {};\n',
      'src/lib/label.ts': `export const label = 'from-lib';\n`,
      'src/lib/components/common/Cycle.svelte': `<script>
  import { label } from '$lib/label';
  let n = $state(0);
  $effect(() => {
    n = n + 1;
  });
</script>
<p>{label}{n}</p>`
    });
    const sub = join(root, 'src/lib/components/common');
    const { findings } = await verifyRepo(sub);
    const hits = ofHazard(findings, 'effect-cycle');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.file).toBe('Cycle.svelte');
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });
});
