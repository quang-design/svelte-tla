import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'bun:test';
import { discoverRepo, walkAst, type AstNode } from '../src/verify/discover.ts';
import { emitTlaTs } from '../src/verify/emit-tla-ts.ts';
import { extractAppModel, slicesOf } from '../src/verify/ir.ts';
import { printExpr, type PrintCtx } from '../src/verify/print.ts';
import { confirmEffectAsync, confirmFindings } from '../src/verify/runtime.ts';
import { runTlaTs } from '../src/verify/tla-check.ts';
import { verifyRepo } from '../src/verify/index.ts';
import type { HazardFinding } from '../src/types.ts';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'svelte-tla-field-trial-'));
  for (const [rel, source] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, source);
  }
  return root;
}

function printCtx(): PrintCtx {
  return {
    awaitValue: '"fromFetch"',
    editValue: '"edited"',
    maxGen: 2,
    stores: new Set()
  };
}

function attachParents(node: AstNode, parent?: AstNode): void {
  if (parent) node.parent = parent;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && typeof (item as AstNode).type === 'string') {
          attachParents(item as AstNode, node);
        }
      }
    } else if (value && typeof value === 'object' && typeof (value as AstNode).type === 'string') {
      attachParents(value as AstNode, node);
    }
  }
}

async function stopLeakedRaf(): Promise<void> {
  (globalThis as { __svelteTlaStopRaf?: boolean }).__svelteTlaStopRaf = true;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 30);
  });
}

describe('field-trial blockers', () => {
  it('does not confirm a later finding from leftover requestAnimationFrame callbacks', async () => {
    (globalThis as { __svelteTlaStopRaf?: boolean }).__svelteTlaStopRaf = false;
    const root = fixture({
      'src/Tween.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    let id = 0;
    const loop = () => {
      if (globalThis.__svelteTlaStopRaf) return;
      n = n + 1;
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
  });
</script>
<p>{n}</p>`,
      'src/Late.svelte': `<script>
  import { onMount } from 'svelte';
  let visible = $state(false);
  onMount(() => {
    setTimeout(() => {
      visible = true;
    }, 250);
  });
</script>
<p>{visible}</p>`
    });
    const files = discoverRepo(root);
    const tween = files.find((file) => file.file === 'src/Tween.svelte');
    const late = files.find((file) => file.file === 'src/Late.svelte');
    expect(tween).toBeDefined();
    expect(late).toBeDefined();
    const findings: HazardFinding[] = [
      {
        file: 'src/Tween.svelte',
        line: 3,
        hazard: 'effect-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: '$effect starts async work that can finish after teardown (noLateAfterDestroy)'
      },
      {
        file: 'src/Late.svelte',
        line: 4,
        hazard: 'onmount-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'onMount starts async work that can finish after teardown (noLateAfterDestroy)'
      }
    ];
    try {
      const confirmed = await confirmFindings(root, files, findings);
      const second = confirmed.find((finding) => finding.file === 'src/Late.svelte');
      expect(second).toBeDefined();
      expect(second?.verdict).not.toBe('CONFIRMED_BUG');
    } finally {
      await stopLeakedRaf();
    }
  });

  it('emits a TypeScript enum under Node strip-only compile', () => {
    const root = fixture({
      'src/flags.ts': `export enum Foo { A }\nexport const value = Foo.A;\n`
    });
    const script = `
      import { createCompiler } from ${JSON.stringify(join(repoRoot, 'src/eval/compile-repo.ts'))};
      const href = createCompiler(${JSON.stringify(root)}).emit(${JSON.stringify(join(root, 'src/flags.ts'))});
      console.log(href);
    `;
    const result = spawnSync(process.execPath.includes('bun') ? 'node' : process.execPath, ['--conditions=browser', '--input-type=module', '-e', script], {
      encoding: 'utf8',
      cwd: repoRoot
    });
    expect(result.status, result.stderr || result.stdout).toBe(0);
    expect(result.stdout).toContain('file:');
  });

  it('emits a .svelte.ts effect that reads host members, this, and enclosing locals', async () => {
    const root = fixture({
      'src/use-thing.svelte.ts': `export class Host {
  root = { id: 1 };
  useThing(options: { flag: boolean }) {
    let destroyed = $state(false);
    let localFlag = options.flag;
    let container: HTMLElement | undefined;
    $effect(() => {
      const rect = container!.getBoundingClientRect().right;
      const hostRoot = this.root;
      const id = setTimeout(() => {
        destroyed = Boolean(localFlag || options.flag || rect || hostRoot);
      }, 10);
      return () => clearTimeout(id);
    });
  }
}
`
    });
    const files = discoverRepo(root);
    expect(files.map((file) => file.file)).toContain('src/use-thing.svelte.ts');
    const model = extractAppModel(files);
    expect(model.errors).toEqual([]);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).not.toContain('0.right');
    expect(source).not.toContain('undefined.root');
    expect(source).toMatch(/\blet options\b/);
    expect(source).toMatch(/\blet localFlag\b/);
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.status).not.toBe('error');
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => finding.message.startsWith('tla-ts check failed'))).toBe(false);
  });

  it('prints a cyclic expression without throwing RangeError', () => {
    const cyclic = {
      type: 'BinaryExpression',
      operator: '+',
      left: null as unknown,
      right: null as unknown,
      start: 0,
      end: 1
    } as AstNode;
    cyclic.left = cyclic;
    cyclic.right = cyclic;
    expect(() => printExpr(cyclic, printCtx())).not.toThrow();
    expect(typeof printExpr(cyclic, printCtx())).toBe('string');
  });

  it('attributes extractAppModel failure to the file that overflowed', () => {
    const root = fixture({
      'src/A.svelte': `<script>
  let n = $state(0);
</script>
<p>{n}</p>`,
      'src/B.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const fileA = files.find((file) => file.file === 'src/A.svelte');
    const fileB = files.find((file) => file.file === 'src/B.svelte');
    expect(fileA).toBeDefined();
    expect(fileB).toBeDefined();
    for (const program of fileB!.programs) attachParents(program);

    expect(() => extractAppModel([fileA!, fileB!])).not.toThrow();

    let injected = false;
    for (const program of fileB!.programs) {
      walkAst(program, (node) => {
        if (injected || node.type !== 'CallExpression') return;
        const callee = node.callee as AstNode | undefined;
        const method =
          callee && typeof callee === 'object' && callee.type === 'Identifier' ? String(callee.name) : undefined;
        if (method !== 'setTimeout') return;
        const args = Array.isArray(node.arguments) ? node.arguments : [];
        const fn = args[0] as AstNode | undefined;
        const body = fn && typeof fn === 'object' ? (fn.body as AstNode | undefined) : undefined;
        if (!body || body.type !== 'BlockStatement' || !Array.isArray(body.body)) return;
        body.body.unshift({
          type: 'ExpressionStatement',
          expression: {
            type: 'AssignmentExpression',
            operator: '=',
            left: { type: 'Identifier', name: 'n', start: 0, end: 0 },
            right: { type: 'YieldExpression', argument: null, start: 0, end: 0 },
            start: 0,
            end: 0
          },
          start: 0,
          end: 0
        } as AstNode);
        injected = true;
      });
    }
    expect(injected).toBe(true);

    let detail = '';
    try {
      const model = extractAppModel([fileA!, fileB!]);
      detail = model.errors.join('\n');
    } catch (error) {
      detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    expect(detail).toContain('src/B.svelte');
    expect(detail.includes('src/A.svelte') && !detail.includes('src/B.svelte')).toBe(false);
  });

  it('waits for a delayed async onMount cleanup before judging teardown', async () => {
    const root = fixture({
      'src/DelayedCleanup.svelte': `<script>
  import { onMount } from 'svelte';
  onMount(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return () => {};
  });
</script>
<p>ok</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = findings.filter((finding) => finding.hazard === 'async-onmount-cleanup');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a disconnecting IntersectionObserver attach as a late write', async () => {
    const root = fixture({
      'src/SafeIo.svelte': `<script>
  function watch(el) {
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) el.textContent = 'seen';
    });
    observer.observe(el);
    fetch('/frame').then(() => {});
    return () => observer.disconnect();
  }
</script>
<div {@attach watch}></div>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/SafeIo.svelte');
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: 'src/SafeIo.svelte',
      line: 2,
      hazard: 'attach-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'attach'
    });
    expect(result.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('confirms a getUserMedia leak whose onMount startup needs nested microtasks', async () => {
    const root = fixture({
      'src/NestedGum.svelte': `<script>
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(() => {
    Promise.resolve()
      .then(() => Promise.resolve())
      .then(() => Promise.resolve())
      .then(() => {
        navigator.mediaDevices.getUserMedia({ audio: true }).then(() => {
          n = 1;
        });
      });
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/NestedGum.svelte');
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: 'src/NestedGum.svelte',
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(result.verdict).toBe('CONFIRMED_BUG');
  });

  it('still confirms a short timer leak when fetch is mentioned but never called', async () => {
    const root = fixture({
      'src/UnusedFetchTimer.svelte': `<script>
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(() => {
    setTimeout(() => {
      n = 1;
    }, 5);
    if (false) fetch('/x');
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/UnusedFetchTimer.svelte');
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: 'src/UnusedFetchTimer.svelte',
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(result.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a getUserMedia leak that starts after a dynamic import', async () => {
    const root = fixture({
      'src/ImportGum.svelte': `<script>
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(() => {
    void import('svelte').then(() => {
      navigator.mediaDevices.getUserMedia({ audio: true }).then(() => {
        n = 1;
      });
    });
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/ImportGum.svelte');
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: 'src/ImportGum.svelte',
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(result.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a delayed track stop after getUserMedia starts from a helper timer', async () => {
    const root = fixture({
      'src/helper.js': `export function later(fn) {
  setTimeout(fn, 5);
}
export function stopLater(stream) {
  setTimeout(() => {
    stream.getTracks().forEach((track) => track.stop());
  }, 10);
}
`,
      'src/LateGumStop.svelte': `<script>
  import { onMount } from 'svelte';
  import { later, stopLater } from './helper.js';
  onMount(() => {
    later(() => {
      navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        stopLater(stream);
      });
    });
  });
</script>
<p>ok</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/LateGumStop.svelte');
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: 'src/LateGumStop.svelte',
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(result.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
    expect(result.evidence ?? '').toContain('stopCalls=1');
    expect(result.evidence ?? '').toContain('controlStopCalls=1');
  });

  it('owns a post-unmount fetch continuation timer even when no microtask was held', async () => {
    const root = fixture({
      'src/FetchTimer.svelte': `<script>
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(() => {
    fetch('/x').then(() => {
      setTimeout(() => {
        n = 1;
      }, 5);
    });
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/FetchTimer.svelte');
    expect(file).toBeDefined();
    const original = globalThis.queueMicrotask.bind(globalThis);
    globalThis.queueMicrotask = ((handler: VoidFunction) => {
      original(handler);
    }) as typeof queueMicrotask;
    try {
      const result = await confirmEffectAsync(root, file, {
        file: 'src/FetchTimer.svelte',
        line: 4,
        hazard: 'onmount-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'onMount'
      });
      expect(result.verdict).toBe('CONFIRMED_BUG');
    } finally {
      globalThis.queueMicrotask = original;
    }
  });

  it('extracts recursive helper calls without overflowing the stack', () => {
    const root = fixture({
      'src/Recursive.svelte': `<script>
  function walk(n) {
    if (n <= 0) return 0;
    return walk(n - 1) + 1;
  }
  function ping() {
    return pong();
  }
  function pong() {
    return ping();
  }
  let n = $state(0);
  $effect(() => {
    const id = setTimeout(() => {
      n = walk(2) + ping();
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const started = Date.now();
    const model = extractAppModel(files);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(model.errors.some((error) => /Maximum call stack size exceeded/i.test(error))).toBe(false);
    expect(slicesOf(model).some((slice) => slice.kind === 'lifecycle-async')).toBe(true);
  });

  it('survives async onMount that rejects when a renamed this prop is missing', async () => {
    const root = fixture({
      'src/Lazy.svelte': `<script lang="ts">
  import { onMount, type Component } from 'svelte';
  let {
    this: importer,
    ...rest
  }: {
    this: () => Promise<Component>;
  } = $props();
  let Comp = $state() as Component;
  onMount(async () => {
    Comp = await importer();
  });
</script>
{#if Comp}
  <Comp {...rest} />
{/if}`,
      'src/Host.svelte': `<script>
  import Lazy from './Lazy.svelte';
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(async () => {
    n = 1;
  });
</script>
<Lazy this={() => import('./Host.svelte')} />
<p>{n}</p>`
    });
    const started = Date.now();
    const report = await verifyRepo(root);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(report.filesScanned).toBeGreaterThan(0);
    expect(report.findings.every((finding) => finding.verdict !== undefined)).toBe(true);
  });

  it('indexes function lookups so large call graphs extract quickly', async () => {
    const helpers = Array.from({ length: 80 }, (_, i) => `function h${i}() { return ${i}; }`).join('\n');
    const calls = Array.from({ length: 80 }, (_, i) => `h${i}();`).join('\n');
    const root = fixture({
      'src/Wide.svelte': `<script>
${helpers}
let n = $state(0);
$effect(() => {
  ${calls}
  const id = setTimeout(() => { n = 1; }, 10);
  return () => clearTimeout(id);
});
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const started = Date.now();
    const model = extractAppModel(files);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(model.errors).toEqual([]);
    expect(slicesOf(model).some((slice) => slice.kind === 'lifecycle-async')).toBe(true);
  });

  it('stores deepProps writes on the same stub without leaking across siblings', async () => {
    const { deepProps } = await import('../src/verify/deep-props.ts');
    const props = deepProps();
    const importer = async () => function Comp() {};
    props.this = importer;
    expect(props.this).toBe(importer);
    const sibling = props.other as Record<string, unknown>;
    sibling.this = 1;
    expect(props.this).toBe(importer);
    expect(sibling.this).toBe(1);
    props.missing = undefined;
    expect(props.missing).toBeUndefined();
  });

  it('does not treat hash/issues as boolean host fields', async () => {
    const root = fixture({
      'src/Hash.svelte': `<script>
  let open = $state(false);
  $effect(() => {
    const onNav = (event) => {
      if (event.hash === '#x' || event.issues > 0) open = true;
    };
    const id = setTimeout(() => onNav({ hash: '#x', issues: 1 }), 10);
    return () => clearTimeout(id);
  });
</script>
<p>{open}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const hash = slice!.cells.find((cell) => cell.name.includes('hash'));
    const issues = slice!.cells.find((cell) => cell.name.includes('issues'));
    expect(hash?.init).not.toBe('false');
    expect(issues?.init).not.toBe('false');
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/host_\w+hashOn\s*=/);
    expect(source).not.toMatch(/host_\w+issuesOn\s*=/);
  });

  it('does not emit boolean toggles for host_ event cells', async () => {
    const root = fixture({
      'src/Swipe.svelte': `<script>
  let open = $state(false);
  $effect(() => {
    const onMove = (event) => {
      if (event.touches.length > 0 && event.innerWidth > 0) open = true;
    };
    const id = setTimeout(() => onMove({ touches: [{ x: 1 }], innerWidth: 800 }), 10);
    window.addEventListener('touchmove', onMove);
    return () => {
      clearTimeout(id);
      window.removeEventListener('touchmove', onMove);
    };
  });
</script>
<p>{open}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    expect(slice!.cells.some((cell) => cell.name.startsWith('host_'))).toBe(true);
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/host_\w+On\s*=/);
    expect(source).not.toMatch(/host_\w+Off\s*=/);
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.status).not.toBe('error');
  });

  it('skips idle timer waits when a confirm has no timers or intercepts', async () => {
    const root = fixture({
      'src/Idle.svelte': `<script>
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(() => {
    n = 1;
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file === 'src/Idle.svelte');
    expect(file).toBeDefined();
    const started = Date.now();
    const result = await confirmEffectAsync(root, file, {
      file: 'src/Idle.svelte',
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(Date.now() - started).toBeLessThan(250);
    expect(result.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('replaces Vite define globals and stubs ?worker imports on emit', async () => {
    const root = fixture({
      'vite.config.ts': `import { defineConfig } from 'vite';
export default defineConfig({
  define: {
    APP_VERSION: JSON.stringify('9.9.9'),
    APP_BUILD_HASH: JSON.stringify('deadbeef')
  }
});
`,
      'src/worker.js': `self.onmessage = () => {};\n`,
      'src/Defined.svelte': `<script>
  import WorkerCtor from './worker.js?worker';
  import SharedCtor from './worker.js?sharedworker';
  // don't confuse the scanner with an apostrophe
  let label = $state(APP_VERSION);
  const note = 'APP_VERSION stays literal';
  const stamped = \`build \${APP_BUILD_HASH}\`;
  const slash = /[/*]/;
  const escaped = /\\/\\//g;
  let count = 4;
  const total = 2;
  const ratio = count++ / total;
  const obj = { in: 8 };
  const member = obj.in / 2;
  const worker = new WorkerCtor();
  worker.postMessage(APP_BUILD_HASH);
  const shared = new SharedCtor();
  shared.port.start();
  shared.port.postMessage('hi');
</script>
<p>{label}</p>
<span>{note}</span>
<em>{stamped}</em>
<small>{ratio}{member}</small>`
    });
    const { ensureDom, loadSvelte } = await import('../src/harness/runtime.ts');
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    await ensureDom();
    const { mount, unmount, flushSync } = await loadSvelte();
    const href = createCompiler(root).emit(join(root, 'src/Defined.svelte'));
    const emitted = await Bun.file(new URL(href)).text();
    expect(emitted).toContain('APP_VERSION stays literal');
    expect(emitted).not.toMatch(/\.APP_VERSION\b/);
    expect(emitted).toContain('build ${"deadbeef"}');
    expect(emitted).toContain('/[/*]/');
    expect(emitted).toContain('/\\/\\//g');
    expect(emitted).toContain('count++ / total');
    expect(emitted).toContain('obj.in / 2');
    expect(emitted).toContain('$.proxy("9.9.9")');
    const mod = (await import(`${href}?t=${Date.now()}`)) as { default: unknown };
    expect(typeof mod.default).toBe('function');
    const target = document.createElement('div');
    document.body.appendChild(target);
    try {
      const instance = mount(mod.default as never, { target });
      flushSync();
      expect(target.textContent).toContain('9.9.9');
      expect(target.textContent).toContain('APP_VERSION stays literal');
      expect(target.textContent).toContain('build deadbeef');
      unmount(instance as never);
    } finally {
      target.remove();
    }
  });

  it('replaces shorthand and dotted Vite defines without corrupting emit', async () => {
    const root = fixture({
      'vite.config.ts': `import { defineConfig } from 'vite';
export default defineConfig({
  define: {
    APP_VERSION: JSON.stringify('9.9.9'),
    'process.env.NODE_ENV': JSON.stringify('production')
  }
});
`,
      'src/Defined.svelte': `<script>
  const packed = { APP_VERSION };
  const env = process.env.NODE_ENV;
  const foo = { process: { env: { NODE_ENV: 'keep-member' } } };
  const member = foo.process.env.NODE_ENV;
  const note = 'process.env.NODE_ENV stays literal';
</script>
<p>{packed.APP_VERSION}</p>
<span>{env}</span>
<em>{note}</em>
<small>{member}</small>`
    });
    const { ensureDom, loadSvelte } = await import('../src/harness/runtime.ts');
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    await ensureDom();
    const { mount, unmount, flushSync } = await loadSvelte();
    const href = createCompiler(root).emit(join(root, 'src/Defined.svelte'));
    const emitted = await Bun.file(new URL(href)).text();
    expect(emitted).toContain('APP_VERSION: "9.9.9"');
    expect(emitted).toContain('"production"');
    expect(emitted).toContain('process.env.NODE_ENV stays literal');
    expect(emitted).toContain('foo.process.env.NODE_ENV');
    expect(emitted).not.toContain('env = process.env.NODE_ENV');
    const mod = (await import(`${href}?t=${Date.now()}`)) as { default: unknown };
    expect(typeof mod.default).toBe('function');
    const target = document.createElement('div');
    document.body.appendChild(target);
    try {
      const instance = mount(mod.default as never, { target });
      flushSync();
      expect(target.textContent).toContain('9.9.9');
      expect(target.textContent).toContain('production');
      expect(target.textContent).toContain('process.env.NODE_ENV stays literal');
      expect(target.textContent).toContain('keep-member');
      unmount(instance as never);
    } finally {
      target.remove();
    }
  });

  it('keeps local, assigned, and commented Vite defines from rewriting emit', async () => {
    const root = fixture({
      'vite.config.ts': `import { defineConfig } from 'vite';
export default defineConfig({
  define: {
    APP_VERSION: JSON.stringify('9.9.9'),
    // DEV_FLAG: JSON.stringify('no'),
    'process.env.NODE_ENV': JSON.stringify('production')
  }
});
`,
      'src/Defined.svelte': `<script>
  const env = process.env.NODE_ENV;
  function localEnv() {
    const process = { env: { NODE_ENV: 'local-env' } };
    return process.env.NODE_ENV;
  }
  function localVer() {
    const APP_VERSION = 'local-ver';
    return APP_VERSION;
  }
  function assignEnv() {
    process.env.NODE_ENV = 'mutated';
    return process.env.NODE_ENV;
  }
  const flag = typeof DEV_FLAG === 'undefined' ? 'no-flag' : DEV_FLAG;
</script>
<p>{env}</p>
<span>{localEnv()}</span>
<em>{localVer()}</em>
<small>{flag}</small>
<i>{assignEnv()}</i>`
    });
    const { ensureDom, loadSvelte } = await import('../src/harness/runtime.ts');
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    await ensureDom();
    const { mount, unmount, flushSync } = await loadSvelte();
    const href = createCompiler(root).emit(join(root, 'src/Defined.svelte'));
    const emitted = await Bun.file(new URL(href)).text();
    expect(emitted).toContain('"production"');
    expect(emitted).toContain("NODE_ENV: 'local-env'");
    expect(emitted).toContain("APP_VERSION = 'local-ver'");
    expect(emitted).toContain("process.env.NODE_ENV = 'mutated'");
    expect(emitted).toContain('DEV_FLAG');
    const mod = (await import(`${href}?t=${Date.now()}`)) as { default: unknown };
    expect(typeof mod.default).toBe('function');
    const target = document.createElement('div');
    document.body.appendChild(target);
    try {
      const instance = mount(mod.default as never, { target });
      flushSync();
      expect(target.textContent).toContain('production');
      expect(target.textContent).toContain('local-env');
      expect(target.textContent).toContain('local-ver');
      expect(target.textContent).toContain('no-flag');
      unmount(instance as never);
    } finally {
      target.remove();
    }
  });

  it('ignores commented Vite define keys', async () => {
    const root = fixture({
      'vite.config.ts': `import { defineConfig } from 'vite';
export default defineConfig({
  define: {
    APP_VERSION: JSON.stringify('9.9.9'),
    // 'DEV_FLAG': JSON.stringify('no'),
    'process.env.NODE_ENV': JSON.stringify('production')
  }
});
`,
      'src/Flag.svelte': `<script>
  const flag = typeof DEV_FLAG === 'undefined' ? 'no-flag' : DEV_FLAG;
</script>
<p>{flag}</p>`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/Flag.svelte'));
    const emitted = await Bun.file(new URL(href)).text();
    expect(emitted).toContain('DEV_FLAG');
    expect(emitted).not.toContain('"no"');
  });

  it('keeps nested define scopes and assignment reads aligned with Vite', async () => {
    const root = fixture({
      'vite.config.ts': `export default { define: { APP_VERSION: JSON.stringify('9.9.9'), 'process.env.NODE_ENV': JSON.stringify('production') } };\n`,
      'src/scopes.js': `export const before = APP_VERSION;
{
  function APP_VERSION() { return 'inner'; }
  const inside = APP_VERSION;
}
export const after = APP_VERSION;
export function computed(obj) {
  obj[APP_VERSION] = process.env.NODE_ENV;
  return obj;
}
export function def(a = APP_VERSION) {
  var APP_VERSION = 'local';
  return a;
}
export function sw(n) {
  switch (n) {
    case 1:
      let APP_VERSION = 'local';
      return APP_VERSION;
  }
  return APP_VERSION;
}
export class C {
  static {
    let APP_VERSION = 'local';
    this.v = APP_VERSION;
  }
}
export const K = class APP_VERSION {
  method() { return APP_VERSION; }
};
export const free = APP_VERSION;
export function assignShort(next) {
  ({ APP_VERSION } = next);
  return next;
}
export function assignShortDef(next) {
  ({ APP_VERSION = 0 } = next);
  return next;
}
export function disc(n) {
  switch (APP_VERSION) {
    case '9.9.9':
      let APP_VERSION = 'local';
      return APP_VERSION;
  }
  return n;
}
`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/scopes.js'));
    const emitted = await Bun.file(new URL(href)).text();
    expect(emitted).toContain('export const before = "9.9.9"');
    expect(emitted).toContain('export const after = "9.9.9"');
    expect(emitted).toContain('export const free = "9.9.9"');
    expect(emitted).toContain('const inside = APP_VERSION');
    expect(emitted).toContain('obj["9.9.9"] = "production"');
    expect(emitted).toContain('a = "9.9.9"');
    expect(emitted).toContain("return APP_VERSION;");
    expect(emitted).toContain('this.v = APP_VERSION');
    expect(emitted).toContain('method() { return APP_VERSION; }');
    expect(emitted).toContain('({ APP_VERSION } = next)');
    expect(emitted).toContain('({ APP_VERSION = 0 } = next)');
    expect(emitted).toContain('switch ("9.9.9")');
    const mod = (await import(`${href}?t=${Date.now()}`)) as {
      before: string;
      after: string;
      free: string;
      def: (a?: string) => string;
      sw: (n: number) => string;
      computed: (obj: Record<string, string>) => Record<string, string>;
      disc: (n: string) => string;
    };
    expect(mod.before).toBe('9.9.9');
    expect(mod.after).toBe('9.9.9');
    expect(mod.free).toBe('9.9.9');
    expect(mod.def()).toBe('9.9.9');
    expect(mod.sw(1)).toBe('local');
    expect(mod.sw(0)).toBe('9.9.9');
    expect(mod.computed({})['9.9.9']).toBe('production');
    expect(mod.disc('no')).toBe('local');
  });

  it('models confirm/alert and $lib store auto-subscriptions without NRC crashes', async () => {
    const root = fixture({
      'src/lib/stores.ts': `import { writable } from 'svelte/store';
export const config = writable({ ok: true });
`,
      'src/Host.svelte': `<script>
  import { config } from '$lib/stores';
  let n = $state(0);
  $effect(() => {
    if (confirm('go') && $config.ok) {
      const id = setTimeout(() => {
        n = alert('done') ? 1 : 2;
      }, 10);
      return () => clearTimeout(id);
    }
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    expect(model.errors).toEqual([]);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/\bconfirm\s*\(/);
    expect(source).not.toMatch(/\balert\s*\(/);
    expect(source).not.toContain('$config');
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.status).not.toBe('error');
  });

  it('emits toggles only for referenced booleans and caps them', () => {
    const root = fixture({
      'src/ToggleCap.svelte': `<script>
  import { onMount } from 'svelte';
  let a = $state(false);
  let b = $state(false);
  let c = $state(false);
  let d = $state(false);
  let unused = $state(false);
  let n = $state(0);
  onMount(() => {
    if (a || b || c || d) {
      const id = setInterval(() => {
        n = n + 1;
      }, 10);
      return () => clearInterval(id);
    }
  });
</script>
<p>{n}{unused}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/unusedOn\s*=/);
    const ons = [...source.matchAll(/export const (\w+)On =/g)].map((match) => match[1]);
    expect(ons.length).toBeLessThanOrEqual(3);
  });

  it('prefers if/&&/||/! guard booleans when capping toggles', () => {
    const source = emitTlaTs({
      kind: 'lifecycle-async',
      id: 'toggle-guard',
      component: 'ToggleGuard',
      file: 'ToggleGuard.svelte',
      line: 1,
      site: 'onmount',
      bounds: { maxGen: 2, maxInflight: 2, maxNav: 2 },
      cells: [
        { name: 'incidentalA', init: 'false' },
        { name: 'incidentalB', init: 'false' },
        { name: 'incidentalC', init: 'false' },
        { name: 'gate', init: 'false' },
        { name: 'n', init: '0' }
      ],
      start: {
        name: 'onMount',
        body: ['row = { incidentalA: true, incidentalB: false, incidentalC: true };', 'if (gate) {', 'n = n + 1;', '}'],
        reinit: [],
        cancelInflight: false
      },
      cleanup: { name: 'onMountCleanup', body: [], reinit: [], cancelInflight: true },
      resolve: { name: 'onMountThen', body: [], reinit: [], cancelInflight: false },
      writes: ['n'],
      steps: []
    });
    const ons = [...source.matchAll(/export const (\w+)On =/g)].map((match) => match[1]);
    expect(ons[0]).toBe('gate');
    expect(ons).toContain('gate');
    expect(ons.length).toBeLessThanOrEqual(3);
  });

  it('keeps Set/Map constructors and object spreads so .has guards stay bounded', async () => {
    const root = fixture({
      'src/Dock.svelte': `<script>
  import { onMount } from 'svelte';
  let tabs = $state([]);
  const dismissed = new Set();
  function updateProcesses(processes) {
    const live = new Map(processes.map((process) => [process.id, process]));
    tabs = tabs.map((tab) => ({ ...tab, ...live.get(tab.id), available: live.has(tab.id) }));
    const known = new Set(tabs.map((tab) => tab.id));
    for (const process of processes) {
      if (!known.has(process.id) && !dismissed.has(process.id)) {
        tabs = [...tabs, { ...process, offset: 0, loaded: false, available: true, finished: false }];
      }
    }
  }
  onMount(() => {
    const id = setInterval(() => {
      updateProcesses([{ id: 'a' }, { id: 'b' }]);
    }, 10);
    return () => clearInterval(id);
  });
</script>
<p>{tabs.length}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    expect(slice!.cells.find((cell) => cell.name === 'dismissed')?.init).toMatch(/new Set\(/);
    const source = emitTlaTs(slice!);
    expect(source).toMatch(/new Set\(/);
    expect(source).toMatch(/new Map\(/);
    expect(source).toMatch(/\.has\s*\(/);
    expect(source).toMatch(/\.\.\.process/);
    expect(source).not.toMatch(/if\s*\(\(!0\s*&&\s*!0\)\)/);
    const started = Date.now();
    const check = await runTlaTs(source, 'set-guard.tla.ts');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(check.status).not.toBe('error');
  }, 30_000);

  it('emits safe Set/Map ctors, Svelte collections, and collection mutations', () => {
    const root = fixture({
      'src/Collections.svelte': `<script>
  import { onMount } from 'svelte';
  import { SvelteSet, SvelteMap } from 'svelte/reactivity';
  let n = $state(0);
  let el;
  const seen = new SvelteSet();
  const bag = new Set(0);
  const slots = new Map(false);
  const reactive = new SvelteMap();
  onMount(() => {
    const id = setInterval(() => {
      if (!seen.has('x')) {
        seen.add('x');
        bag.add('y');
        slots.set('z', 1);
        reactive.set('w', 2);
        el.classList.add('active');
        el.clear();
        n = n + 1;
      }
    }, 10);
    return () => clearInterval(id);
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    expect(slice!.cells.find((cell) => cell.name === 'seen')?.init).toBe('new Set()');
    expect(slice!.cells.find((cell) => cell.name === 'bag')?.init).toBe('new Set()');
    expect(slice!.cells.find((cell) => cell.name === 'slots')?.init).toBe('new Map()');
    expect(slice!.cells.find((cell) => cell.name === 'reactive')?.init).toBe('new Map()');
    const source = emitTlaTs(slice!);
    expect(source).toMatch(/seen\.add\s*\(/);
    expect(source).toMatch(/bag\.add\s*\(/);
    expect(source).toMatch(/slots\.set\s*\(/);
    expect(source).toMatch(/reactive\.set\s*\(/);
    expect(source).not.toMatch(/new Set\(0\)/);
    expect(source).not.toMatch(/new Map\(false\)/);
    expect(source).not.toMatch(/classList\.add|el\.clear/);
  });

  it('times out pathological tla-ts checks instead of hanging', async () => {
    const previous = process.env.SVELTE_TLA_TLA_TIMEOUT_WARM_MS;
    try {
      const bits = Array.from({ length: 16 }, (_, i) => `let b${i} = false;`).join('\n');
      const toggles = Array.from({ length: 16 }, (_, i) => {
        return `export const b${i}On = () => {\n  b${i} = true;\n};\n\nexport const b${i}Off = () => {\n  b${i} = false;\n};`;
      }).join('\n\n');
      const source = `${bits}
let attached = true;
let inflight = 0;
let late = 0;
export const onMount = () => {
  if (!attached) return;
  if (inflight >= 2) return;
  inflight = inflight + 1;
};
export const onMountCleanup = () => {
  if (!attached) return;
  attached = false;
};
export const onMountThen = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
};
${toggles}
export const noLateAfterDestroy = () => late === 0;
`;
      await runTlaTs(
        `let attached = true; let inflight = 0; let late = 0;
export const onMount = () => { if (!attached) return; if (inflight >= 2) return; inflight = inflight + 1; };
export const onMountCleanup = () => { if (!attached) return; attached = false; };
export const onMountThen = () => { if (inflight <= 0) return; inflight = inflight - 1; };
export const noLateAfterDestroy = () => late === 0;`,
        'warmup.tla.ts'
      );
      process.env.SVELTE_TLA_TLA_TIMEOUT_WARM_MS = '1500';
      const started = Date.now();
      const check = await runTlaTs(source, 'pathological.tla.ts');
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(check.status).toBe('error');
      expect(check.message).toBe('tla-ts timeout');
    } finally {
      if (previous === undefined) delete process.env.SVELTE_TLA_TLA_TIMEOUT_WARM_MS;
      else process.env.SVELTE_TLA_TLA_TIMEOUT_WARM_MS = previous;
    }
  }, 60_000);

  it('does not confirm a setTimeout scheduled inside onDestroy as a leak', async () => {
    const root = fixture({
      'src/FocusRestore.svelte': `<script>
  import { onMount, onDestroy } from 'svelte';
  let closed = false;
  let opener;
  const mobile = false;
  onMount(() => {
    opener = document.body;
  });
  onDestroy(() => {
    closed = true;
    setTimeout(() => {
      if (!mobile && opener?.isConnected) opener.focus();
    }, 0);
  });
</script>
<p>{closed}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('FocusRestore.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 6,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(result.verdict).not.toBe('CONFIRMED_BUG');
    expect(result.evidence ?? '').not.toMatch(/callbacksAfterUnmount=[1-9]/);
  });

  it.each([
    ['onDestroy', `onDestroy(() => { onClose(); });`, false],
    ['effect cleanup', `$effect(() => { return () => { onClose(); }; });`, false],
    ['late fetch', `onMount(() => { fetch('/data').then(() => onClose()); });`, true]
  ])('counts parent callbacks after unmount only for late work: %s', async (_name, body, late) => {
    const root = fixture({
      'src/Notify.svelte': `<script>
  import { onMount, onDestroy } from 'svelte';
  let { onClose } = $props();
  onMount(() => {
    const timer = setTimeout(() => {}, 1000);
    return () => clearTimeout(timer);
  });
  ${body}
</script>
<p>notify</p>`
    });
    const file = discoverRepo(root).find((item) => item.file.endsWith('Notify.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    if (late) {
      expect(result.verdict).toBe('CONFIRMED_BUG');
      expect(result.evidence).toMatch(/callbacksAfterUnmount=[1-9]/);
    } else {
      expect(result.verdict).toBe('NEEDS_RUNTIME_CHECK');
      expect(result.evidence).toContain('late-resolve outcome was inconclusive');
    }
  });

  it('still confirms a lifetime setInterval leak when onDestroy also schedules a timer', async () => {
    const root = fixture({
      'src/LeakAndDestroy.svelte': `<script>
  import { onMount, onDestroy } from 'svelte';
  let n = $state(0);
  onMount(() => {
    setInterval(() => {
      n = n + 1;
    }, 5);
  });
  onDestroy(() => {
    setTimeout(() => {}, 0);
  });
</script>
<p>{n}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('LeakAndDestroy.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 4,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount'
    });
    expect(result.verdict).toBe('CONFIRMED_BUG');
    expect(result.evidence ?? '').toMatch(/callbacksAfterUnmount=[1-9]/);
  });

  it('confirms nested $lib timer leaks that previously failed to mount', async () => {
    const root = fixture({
      'svelte.config.js': 'export default {};\n',
      'src/lib/constants.ts': `export const WEBP_BASE64 = 'abc';\n`,
      'src/lib/components/common/Slide.svelte': `<script>
  import { onMount } from 'svelte';
  import { WEBP_BASE64 } from '$lib/constants';
  export let duration = 5000;
  let imageUrl = '';
  onMount(() => {
    imageUrl = WEBP_BASE64;
    setInterval(() => {
      imageUrl = WEBP_BASE64;
    }, duration);
  });
</script>
<img src={imageUrl} alt="" />`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Slide.svelte'));
    expect(file).toBeDefined();
    const result = await confirmFindings(root, files, [
      {
        file: file!.file,
        line: 6,
        hazard: 'onmount-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'onmount starts async work that can finish after teardown (noLateAfterDestroy)'
      }
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(result[0]?.evidence ?? '').toMatch(/callbacksAfterUnmount|continued after unmount/i);
    expect(result[0]?.evidence ?? '').not.toMatch(/missing \$lib|could not mount/i);
  });

  it('prints a stubbed for-of iterable so tla-ts can parse member length', async () => {
    const root = fixture({
      'src/audio.ts': `export async function play() {
  await Promise.resolve();
  for (const tone of unknownTones) {
    if (tone.delay) continue;
  }
}
`,
      'src/Toast.svelte': `<script>
  import { onMount } from 'svelte';
  import { play } from './audio.ts';
  onMount(() => {
    void play();
  });
</script>
<p>toast</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async' && item.file.endsWith('Toast.svelte'));
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/(?<![\w.$)])\d+\.length/);
    const parsed = source.replaceAll('export ', '');
    expect(() => new Function(parsed)).not.toThrow();
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.status).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/numeric literal/);
  });

  it('does not treat a child component timer as the parent onMount async work', async () => {
    const root = fixture({
      'src/Child.svelte': `<script>
  import { onMount } from 'svelte';
  let canvas;
  onMount(() => {
    const context = canvas.getContext('2d');
    if (!context) return;
    const draw = () => {
      context.fillRect(0, 0, 1, 1);
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
    return () => {};
  });
</script>
<canvas bind:this={canvas}></canvas>`,
      'src/Parent.svelte': `<script>
  import { onMount } from 'svelte';
  import Child from './Child.svelte';
  let label = '';
  async function load() {
    label = 'ready';
  }
  onMount(() => {
    load();
  });
</script>
<Child />
<p>{label}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Parent.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 9,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount starts async work that can finish after teardown (noLateAfterDestroy)'
    });
    expect(result.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
    expect(result.evidence ?? '').not.toMatch(/hit async APIs/);
  });

  it('keeps attach models checkable when a helper writes a host field on a local node', async () => {
    const root = fixture({
      'src/playback.ts': `export function createPlayback() {
  let stageEl;
  let timer;
  function play() {
    if (!stageEl) return;
    stageEl.innerHTML = '';
    timer = setTimeout(() => {
      ticks = ticks + 1;
    }, 5);
  }
  const attach = (el) => {
    stageEl = el;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0] && entries[0].isIntersecting) play();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      stageEl = undefined;
    };
  };
  return { attach };
}
`,
      'src/Card.svelte': `<script>
  import { createPlayback } from './playback.ts';
  let ticks = $state(0);
  const playback = createPlayback();
</script>
<div {@attach playback.attach}></div>
<p>{ticks}</p>`
    });
    const files = discoverRepo(root);
    const model = extractAppModel(files);
    const slice = slicesOf(model).find((item) => item.kind === 'lifecycle-async' && item.file.endsWith('Card.svelte'));
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/\blet undefined\b/);
    expect(source).not.toMatch(/^\s*undefined\s*=/m);
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.status).not.toBe('error');
    const result = await verifyRepo(root);
    const attach = result.findings.find((finding) => finding.hazard === 'attach-async-no-cancel');
    expect(attach?.message ?? '').not.toMatch(/tla-ts check failed/);
  }, 60_000);

  it('keeps an onMount that only registers a helper timer in the lifecycle model', async () => {
    const root = fixture({
      'src/Dropdown.svelte': `<script>
  import { onMount, onDestroy } from 'svelte';
  let settleTimers = [];
  function scheduleSettled() {
    settleTimers.push(setTimeout(() => {
      settleTimers = [];
    }, 5));
  }
  onMount(() => {
    window.addEventListener('resize', scheduleSettled);
  });
  onDestroy(() => {
    for (const timer of settleTimers) clearTimeout(timer);
    window.removeEventListener('resize', scheduleSettled);
  });
</script>
<p>menu</p>`
    });
    const files = discoverRepo(root);
    const slice = slicesOf(extractAppModel(files)).find(
      (item) => item.kind === 'lifecycle-async' && item.file.endsWith('Dropdown.svelte')
    );
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.status).not.toBe('error');
  }, 60_000);

  it('declares a store before a local that reads it in the model init', async () => {
    const root = fixture({
      'src/user.ts': `import { writable } from 'svelte/store';
export const user = writable({ id: 'u1', name: 'n' });
`,
      'src/Board.svelte': `<script>
  import { onMount } from 'svelte';
  import { user } from './user.ts';
  const me = { id: $user?.id ?? '', name: $user?.name ?? '' };
  let others = [];
  onMount(() => {
    const timer = setTimeout(() => {
      others = [{ name: me.name }];
    }, 5);
    return () => clearTimeout(timer);
  });
</script>
<p>{others.length}</p>`
    });
    const files = discoverRepo(root);
    const slice = slicesOf(extractAppModel(files)).find(
      (item) => item.kind === 'lifecycle-async' && item.file.endsWith('Board.svelte')
    );
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const userAt = source.indexOf('let user =');
    const meAt = source.indexOf('let me =');
    expect(userAt).toBeGreaterThan(-1);
    expect(meAt).toBeGreaterThan(-1);
    expect(userAt).toBeLessThan(meAt);
    const check = await runTlaTs(source, 'lifecycle-async.tla.ts');
    expect(check.message ?? '').not.toMatch(/before initialization/);
    expect(check.status).not.toBe('error');
  }, 60_000);

  it('declares helpers that an editor calls while an async write is in flight', async () => {
    const root = fixture({
      'src/Board.svelte': `<script>
  let text = $state('hi');
  const addNode = (next) => {
    text = next;
    return next;
  };
  const place = () => {
    addNode('placed');
  };
  const load = async () => {
    const res = await fetch('/board');
    text = await res.text();
  };
</script>
<button onclick={place}>place</button>
<button onclick={() => load()}>load</button>
<p>{text}</p>`
    });
    const files = discoverRepo(root);
    const slice = slicesOf(extractAppModel(files)).find(
      (item) => item.kind === 'stale-write' && item.file.endsWith('Board.svelte')
    );
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toMatch(/\blet addNode = /);
    const check = await runTlaTs(source, 'stale-write.tla.ts');
    expect(check.message ?? '').not.toMatch(/addNode is not defined/);
    expect(check.status).not.toBe('error');
  }, 60_000);

  it('does not snapshot a for-of loop local as a stale-write cell', async () => {
    const root = fixture({
      'src/Import.svelte': `<script>
  let nodes = $state([]);
  const edit = () => {
    nodes = [...nodes, { file: 'a' }];
  };
  const importJson = async () => {
    const parsed = { nodes: [{ type: 'file', file: '/x' }] };
    for (const node of parsed.nodes) {
      const res = await fetch(node.file);
      node.file = await res.text();
    }
    nodes = parsed.nodes;
  };
</script>
<button onclick={edit}>edit</button>
<button onclick={() => importJson()}>import</button>`
    });
    const files = discoverRepo(root);
    const slice = slicesOf(extractAppModel(files)).find(
      (item) => item.kind === 'stale-write' && item.file.endsWith('Import.svelte')
    );
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).not.toMatch(/\bconst before_node\b/);
    expect(source).toMatch(/\blet node = /);
  }, 60_000);

  it('mounts a component that imports bits-ui LinkPreview', async () => {
    const root = fixture({
      'src/Preview.svelte': `<script>
  import { onMount } from 'svelte';
  import { LinkPreview } from 'bits-ui';
  let open = $state(false);
  onMount(() => {
    open = true;
  });
</script>
<LinkPreview.Root bind:open>
  <LinkPreview.Trigger>open</LinkPreview.Trigger>
  <LinkPreview.Content>preview</LinkPreview.Content>
</LinkPreview.Root>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Preview.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 6,
      hazard: 'onmount-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'onMount starts async work that can finish after teardown (noLateAfterDestroy)'
    });
    expect(result.evidence ?? '').not.toMatch(/LinkPreview|could not mount/);
  });

  it('resolves a non-allowlisted app package that starts requestAnimationFrame', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'frame-loop-app',
        type: 'module',
        dependencies: { 'frame-loop': '1.0.0', svelte: '5.59.2' }
      }),
      'node_modules/frame-loop/package.json': JSON.stringify({
        name: 'frame-loop',
        type: 'module',
        main: 'index.js',
        exports: './index.js'
      }),
      'node_modules/frame-loop/index.js': `export function start(el) {
  let live = true;
  let frame = 0;
  const tick = () => {
    if (!live) return;
    el.setAttribute('data-frame-loop', '1');
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => { live = false; cancelAnimationFrame(frame); };
}
`,
      'src/playback.ts': `import type { Attachment } from 'svelte/attachments';
import { start } from 'frame-loop';
export function createPlayback() {
  let ticks = 0;
  const attach: Attachment<HTMLElement> = (el) => {
    start(el);
    setTimeout(() => {
      ticks += 1;
      el.setAttribute('data-ticks', String(ticks));
    }, 10000);
  };
  return { attach };
}
`,
      'src/Card.svelte': `<script>
  import { createPlayback } from './playback.ts';
  const playback = createPlayback();
</script>
<div {@attach playback.attach}></div>
`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/playback.ts'));
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    expect(emitted).toContain(join(root, 'node_modules/frame-loop'));
    const { findings } = await verifyRepo(root);
    const hits = findings.filter((finding) => finding.hazard === 'attach-async-no-cancel');
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  }, 60_000);

  it('resolves nested app package imports from the installed file', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'raf-kit-app',
        type: 'module',
        dependencies: { 'raf-kit': '1.0.0', svelte: '5.59.2' }
      }),
      'node_modules/raf-kit/package.json': JSON.stringify({
        name: 'raf-kit',
        type: 'module',
        main: 'index.js',
        exports: './index.js'
      }),
      'node_modules/raf-kit/index.js': `export { start } from './child.js';\n`,
      'node_modules/raf-kit/child.js': `export function start(el) {
  let live = true;
  let frame = 0;
  const tick = () => {
    if (!live) return;
    el.setAttribute('data-raf-kit', '1');
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => { live = false; cancelAnimationFrame(frame); };
}
`,
      'src/playback.ts': `import type { Attachment } from 'svelte/attachments';
import { start } from 'raf-kit';
export function createPlayback() {
  let ticks = 0;
  const attach: Attachment<HTMLElement> = (el) => {
    start(el);
    setTimeout(() => {
      ticks += 1;
      el.setAttribute('data-ticks', String(ticks));
    }, 10000);
  };
  return { attach };
}
`,
      'src/Card.svelte': `<script>
  import { createPlayback } from './playback.ts';
  const playback = createPlayback();
</script>
<div {@attach playback.attach}></div>
`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/playback.ts'));
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    expect(emitted).toContain(join(root, 'node_modules/raf-kit'));
    expect(readFileSync(join(root, 'node_modules/raf-kit/index.js'), 'utf8')).toMatch(/from ['"]\.\/child\.js['"]/);
    const { findings } = await verifyRepo(root);
    const hits = findings.filter((finding) => finding.hazard === 'attach-async-no-cancel');
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  }, 60_000);

  it('stubs installed @lucide/svelte icon entrypoints', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'lucide-app',
        type: 'module',
        dependencies: { '@lucide/svelte': '1.81.0', svelte: '5.59.2' }
      }),
      'node_modules/@lucide/svelte/package.json': JSON.stringify({
        name: '@lucide/svelte',
        type: 'module',
        exports: {
          './icons/*': {
            svelte: './dist/icons/*.js',
            default: './dist/icons/*.js'
          }
        }
      }),
      'node_modules/@lucide/svelte/dist/icons/mail.js': `export { default } from "./mail.svelte";\n`,
      'node_modules/@lucide/svelte/dist/icons/mail.svelte': `<svg></svg>\n`,
      'src/Mail.svelte': `<script>
  import MailIcon from '@lucide/svelte/icons/mail';
  let email = $state('');
  async function save() {
    const res = await fetch('/save');
    const data = await res.json();
    email = data.content?.[0]?.text ?? email;
  }
</script>
<form>
  <MailIcon />
  <input bind:value={email} />
  <button type="button" onclick={save}>Save</button>
</form>
`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/Mail.svelte'));
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    expect(emitted).not.toContain('node_modules/@lucide/svelte');
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => (finding.evidence ?? '').includes('MailIcon is not a function'))).toBe(false);
    expect(findings.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(true);
  }, 60_000);

  it('stubs installed @codemirror packages instead of resolving file URLs', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'codemirror-app',
        type: 'module',
        dependencies: { '@codemirror/language-data': '6.5.1', svelte: '5.59.2' }
      }),
      'node_modules/@codemirror/language-data/package.json': JSON.stringify({
        name: '@codemirror/language-data',
        type: 'module',
        main: 'index.js',
        exports: './index.js'
      }),
      'node_modules/@codemirror/language-data/index.js': `export const languages = [];\n`,
      'src/Editor.svelte': `<script>
  import { onMount } from 'svelte';
  import { languages } from '@codemirror/language-data';
  onMount(async () => {
    await Promise.resolve(languages);
    return () => {};
  });
</script>
<p>ok</p>
`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/Editor.svelte'));
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    expect(emitted).not.toContain('node_modules/@codemirror/language-data');
    const { findings } = await verifyRepo(root);
    const hits = findings.filter((finding) => finding.hazard === 'async-onmount-cleanup');
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  }, 60_000);

  it('resolves the import entry when a package also ships a require build', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'dual-i18n-app',
        type: 'module',
        dependencies: { 'dual-i18n': '1.0.0', svelte: '5.59.2' }
      }),
      'node_modules/dual-i18n/package.json': JSON.stringify({
        name: 'dual-i18n',
        type: 'module',
        main: './index.cjs',
        module: './index.js',
        exports: {
          '.': {
            require: './index.cjs',
            import: './index.js'
          }
        }
      }),
      'node_modules/dual-i18n/index.cjs': `module.exports = { default: { default: class {} } };\n`,
      'node_modules/dual-i18n/index.js': `export default class DualI18n {
  constructor() {
    this.ok = true;
  }
}
`,
      'src/App.svelte': `<script>
  import DualI18n from 'dual-i18n';
  const i18n = new DualI18n();
</script>
<p>{i18n.ok ? 'ready' : 'no'}</p>`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/App.svelte'));
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    expect(emitted).toContain(join(root, 'node_modules/dual-i18n/index.js'));
    expect(emitted).not.toContain('index.cjs');
    const { mount, unmount, flushSync } = await import('svelte');
    const { ensureDom } = await import('../src/harness/runtime.ts');
    await ensureDom();
    const mod = (await import(`${href}?t=${Date.now()}`)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target });
    flushSync();
    expect(target.textContent).toContain('ready');
    unmount(instance);
    target.remove();
  });

  it('strips an installed .mts package before mount', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'mts-app',
        type: 'module',
        dependencies: { 'mts-ui': '1.0.0', svelte: '5.59.2' }
      }),
      'node_modules/mts-ui/package.json': JSON.stringify({
        name: 'mts-ui',
        type: 'module',
        exports: { '.': './index.mts' }
      }),
      'node_modules/mts-ui/index.mts': `export function label(): string {
  return 'mts-ok';
}
`,
      'src/App.svelte': `<script>
  import { label } from 'mts-ui';
</script>
<p>{label()}</p>`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/App.svelte'));
    const { mount, unmount, flushSync } = await import('svelte');
    const { ensureDom } = await import('../src/harness/runtime.ts');
    await ensureDom();
    const mod = (await import(`${href}?t=${Date.now()}`)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target });
    flushSync();
    expect(target.textContent).toContain('mts-ok');
    unmount(instance);
    target.remove();
  });

  it('rewrites $app imports from an installed TypeScript package', async () => {
    const root = fixture({
      'package.json': JSON.stringify({
        name: 'kit-ui-app',
        type: 'module',
        dependencies: { 'kit-ui': '1.0.0', svelte: '5.59.2' }
      }),
      'node_modules/kit-ui/package.json': JSON.stringify({
        name: 'kit-ui',
        type: 'module',
        exports: { '.': './index.ts' }
      }),
      'node_modules/kit-ui/index.ts': `import { page } from '$app/state';
export function path() {
  return page.url.pathname;
}
`,
      'src/App.svelte': `<script>
  import { onMount } from 'svelte';
  import { path } from 'kit-ui';
  let href = $state('');
  onMount(() => {
    href = path();
  });
</script>
<p>{href}</p>`
    });
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    const href = createCompiler(root).emit(join(root, 'src/App.svelte'));
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    expect(emitted).not.toContain(join(root, 'node_modules/kit-ui/index.ts'));
    const { mount, unmount, flushSync } = await import('svelte');
    const { ensureDom } = await import('../src/harness/runtime.ts');
    await ensureDom();
    const mod = (await import(`${href}?t=${Date.now()}`)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target });
    flushSync();
    expect(target.textContent).toContain('/');
    unmount(instance);
    target.remove();
  });
});
