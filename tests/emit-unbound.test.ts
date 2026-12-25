import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { discoverRepo } from '../src/verify/discover.ts';
import { emitTlaTs } from '../src/verify/emit-tla-ts.ts';
import { extractAppModel, slicesOf } from '../src/verify/ir.ts';
import { runTlaTs } from '../src/verify/tla-check.ts';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'svelte-tla-emit-unbound-'));
  for (const [rel, source] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, source);
  }
  return root;
}

function sliceSource(root: string, kind: string): string {
  const files = discoverRepo(root);
  const model = extractAppModel(files);
  expect(model.errors).toEqual([]);
  const slice = slicesOf(model).find((item) => item.kind === kind);
  expect(slice).toBeDefined();
  return emitTlaTs(slice!);
}

describe('emit unbound names and host calls', () => {
  it('declares $lib store auto-subscriptions used in lifecycle slices', async () => {
    const root = fixture({
      'src/lib/stores.ts': `import { writable } from 'svelte/store';
export const user = writable({ role: 'user' });
`,
      'src/Host.svelte': `<script>
  import { onMount } from 'svelte';
  import { user } from '$lib/stores';
  let n = $state(0);
  onMount(() => {
    if ($user.role !== 'admin') return;
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet user = /);
    expect(source).not.toContain('$user');
    const check = await runTlaTs(source, 'store-auto-sub.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('binds child-imported helpers used in object-literal cell inits', async () => {
    const root = fixture({
      'src/lib/apis/models.ts': `export function getModelById(id) { return { id }; }
`,
      'src/Child.svelte': `<script>
  import { getModelById } from '$lib/apis/models';
  let { onsave } = $props();
  const loaders = { models: getModelById };
  async function save() {
    await fetch('/y');
    onsave(loaders);
  }
</script>
<button onclick={save}>save</button>`,
      'src/Parent.svelte': `<script>
  import Child from './Child.svelte';
  let n = $state(0);
  async function load() {
    await fetch('/x');
    n = 1;
  }
  function edit() {
    n = 2;
  }
</script>
<Child onsave={edit} />
<button onclick={load}>load</button>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'stale-write');
    expect(source).toMatch(/let loaders = /);
    expect(source.includes('let getModelById = 0') || /models:\s*0/.test(source)).toBe(true);
    expect(source).not.toMatch(/\bgetModelById\b(?!\s*=)/);
    const check = await runTlaTs(source, 'child-import.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('stubs browser globals used in effect bodies', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    if (getComputedStyle(document.body).display !== 'none' && HTMLElement) {
      n = 0;
    }
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\bgetComputedStyle\s*\(/);
    expect(source).not.toMatch(/\bHTMLElement\b/);
    const check = await runTlaTs(source, 'browser-globals.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('does not invoke import members or host matches as functions', async () => {
    const root = fixture({
      'src/lib/origins.ts': `export const COMMUNITY_ORIGINS = loadOrigins();
function loadOrigins() { return ['https://a.example']; }
`,
      'src/Host.svelte': `<script>
  import { COMMUNITY_ORIGINS } from '$lib/origins';
  let n = $state(0);
  $effect(() => {
    if (COMMUNITY_ORIGINS.includes('https://a.example')) {
      n = 0;
    }
    const onClick = (event) => {
      if (event.target.matches('.x')) n = 0;
    };
    window.addEventListener('click', onClick);
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => {
      clearTimeout(id);
      window.removeEventListener('click', onClick);
    };
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/host_[A-Za-z0-9_]+\s*\(/);
    expect(source).not.toMatch(/\.matches\s*\(/);
    const check = await runTlaTs(source, 'host-call.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('keeps local helper calls after a cell init names the helper', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  function bump() {
    n = 1;
  }
  const alias = bump;
  $effect(() => {
    fetch('/x').then(() => {
      bump();
    });
  });
</script>
<p>{n}{alias}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\bbump\s*\(/);
    const check = await runTlaTs(source, 'helper-call.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('declares #lib store auto-subscriptions used in lifecycle slices', async () => {
    const root = fixture({
      'src/lib/stores.ts': `import { writable } from 'svelte/store';
export const user = writable({ role: 'user' });
`,
      'src/Host.svelte': `<script>
  import { onMount } from 'svelte';
  import { user } from '#lib/stores';
  let n = $state(0);
  onMount(() => {
    if ($user.role !== 'admin') return;
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet user = /);
    expect(source).not.toContain('$user');
    const check = await runTlaTs(source, 'hash-lib-store.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('collapses imported store inits that name exporting-module locals', async () => {
    const root = fixture({
      'src/lib/stores.ts': `import { writable } from 'svelte/store';
const seed = { role: 'user' };
export const user = writable(seed);
`,
      'src/Host.svelte': `<script>
  import { onMount } from 'svelte';
  import { user } from '$lib/stores';
  let n = $state(0);
  onMount(() => {
    if ($user.role !== 'admin') return;
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet user = /);
    expect(source).not.toMatch(/\bseed\b/);
    const check = await runTlaTs(source, 'foreign-init.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('prints instanceof against stubbed constructors as false', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  let node;
  $effect(() => {
    if (node instanceof HTMLElement) {
      n = 0;
    }
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<div bind:this={node}></div>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/instanceof\s+0/);
    expect(source).not.toMatch(/\bHTMLElement\b/);
    const check = await runTlaTs(source, 'instanceof.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('does not call methods on stubbed import results', async () => {
    const root = fixture({
      'src/lib/api.ts': `export function getItems() { return ['a']; }
`,
      'src/Host.svelte': `<script>
  import { getItems } from '$lib/api';
  let n = $state(0);
  $effect(() => {
    const items = getItems();
    if (items.includes('a') || items.map || 'a'.startsWith) {
      n = 0;
    }
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\bitems\.includes\s*\(/);
    const check = await runTlaTs(source, 'stub-method.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('declares parenthesized cell inits after the names they read', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let max = $state(1);
  let next = $state(max + 1);
  let n = $state(0);
  $effect(() => {
    const id = setTimeout(() => {
      n = next;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    const maxAt = source.search(/\blet max = /);
    const nextAt = source.search(/\blet next = /);
    expect(maxAt).toBeGreaterThan(-1);
    expect(nextAt).toBeGreaterThan(-1);
    expect(maxAt).toBeLessThan(nextAt);
    const check = await runTlaTs(source, 'paren-init.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('does not call free helpers stubbed to zero', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    fetch('/x').then(() => {
      n = mystery();
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\bmystery\s*\(/);
    const check = await runTlaTs(source, 'free-helper.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('does not declare free identifier reads as cells', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    if (freeName) n = 0;
    const id = setTimeout(() => {
      n = 1;
    }, 10);
    return () => clearTimeout(id);
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\blet freeName =/);
    expect(source).not.toMatch(/\bfreeName\b/);
    const check = await runTlaTs(source, 'free-read.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/ReferenceError/);
  });

  it('keeps declared names in cell initializers', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let max = $state(1);
  let n = $state(max);
  function bump() {
    n = 1;
  }
  const alias = bump;
  $effect(() => {
    fetch('/x').then(() => {
      alias();
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet n = max\b/);
    expect(source).toMatch(/\blet alias = bump\b/);
    expect(source).toMatch(/\blet bump = /);
    expect(source).not.toMatch(/\blet alias = 0\b/);
    const check = await runTlaTs(source, 'alias-init.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/ReferenceError|is not defined/);
  });

  it('declares destructured locals used in lifecycle slices', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const user = { role: 'admin' };
  const { role } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (role) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet role = /);
    const check = await runTlaTs(source, 'destructure-local.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/ReferenceError/);
  });

  it('does not emit destructure inits that name undeclared sources', async () => {
    const root = fixture({
      'src/lib/user.ts': `export const user = { role: 'admin' };
`,
      'src/Host.svelte': `<script>
  import { user } from '$lib/user';
  let n = $state(0);
  const { role } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (role) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\buser\.role\b/);
    const check = await runTlaTs(source, 'import-destructure.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('does not emit invalid destructure property access', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const user = { 'display-name': 'a', 0: 1 };
  const { 'display-name': displayName, 0: first } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (displayName || first) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/user\.display-name/);
    expect(source).not.toMatch(/user\.0/);
    const check = await runTlaTs(source, 'literal-key.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('keeps known values from state object destructure', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  let { ready } = $state({ ready: true });
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    const check = await runTlaTs(source, 'state-destructure.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('does not initialize aliases to undeclared async helpers', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  async function bump() {
    n = 1;
  }
  const alias = bump;
  $effect(() => {
    fetch('/x').then(() => {
      alias();
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\balias = bump\b/);
    const check = await runTlaTs(source, 'async-alias.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('declares helpers named by local aliases', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  function bump() {
    n = 1;
  }
  async function load() {
    const alias = bump;
    await fetch('/x');
    n = alias ? 1 : 0;
  }
  function edit() {
    n = 2;
  }
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'stale-write');
    expect(source).toMatch(/\blet bump = /);
    const check = await runTlaTs(source, 'local-alias.tla.ts');
    expect(check.status, check.message).not.toBe('error');
  });

  it('declares identifier $props bindings', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let props = $props();
  let n = $state(0);
  $effect(() => {
    fetch('/x').then(() => {
      if (props) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet props = /);
    expect(source).not.toMatch(/\blet props = 0\b/);
    const check = await runTlaTs(source, 'props-ident.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('keeps known values through destructure alias chains', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const user = { ready: true };
  const alias = user;
  const { ready } = alias;
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    const check = await runTlaTs(source, 'alias-destructure.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('keeps known values from imported object destructure', async () => {
    const root = fixture({
      'src/lib/user.ts': `export const user = { ready: true };
`,
      'src/Host.svelte': `<script>
  import { user } from '$lib/user';
  let n = $state(0);
  const { ready } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    expect(source).not.toMatch(/\buser\.ready\b/);
    const check = await runTlaTs(source, 'import-object-destructure.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('declares defaulted and rest array destructure bindings', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const [ready = true, ...rest] = [];
  $effect(() => {
    fetch('/x').then(() => {
      if (ready || rest) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    expect(source).toMatch(/\blet rest = /);
    const check = await runTlaTs(source, 'array-default.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/ReferenceError/);
  });

  it('keeps rest array methods callable after destructure', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const [first, ...rest] = [false, "a"];
  $effect(() => {
    fetch('/x').then(() => {
      if (rest.includes("a")) n = 1;
    });
  });
</script>
<p>{n}{first}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet rest = /);
    expect(source).not.toMatch(/\blet rest = 1\b/);
    const check = await runTlaTs(source, 'rest-includes.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/TypeError|is not a function/);
    expect(check.status, check.message).toBe('violation');
  });

  it('keeps nested object fields after destructure', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const { user } = { user: { role: "admin" } };
  $effect(() => {
    fetch('/x').then(() => {
      if (user.role === "admin") n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet user = /);
    expect(source).not.toMatch(/\blet user = 1\b/);
    const check = await runTlaTs(source, 'object-destructure-field.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('follows reused names across imported alias modules', async () => {
    const root = fixture({
      'src/lib/leaf.ts': `export const src = { ready: true };
`,
      'src/lib/mid.ts': `import { src as user } from "./leaf";
export const out = user;
`,
      'src/Host.svelte': `<script>
  import { out } from "$lib/mid";
  const user = out;
  let n = $state(0);
  const { ready } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    const check = await runTlaTs(source, 'cross-module-alias.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('keeps nested alias fields from shorthand object sources', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const user = { ready: true };
  const wrap = { user };
  const { user: { ready } } = wrap;
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    const check = await runTlaTs(source, 'nested-alias.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('reads object exports from module scripts', async () => {
    const root = fixture({
      'src/Box.svelte': `<script module>
  export const user = { ready: true };
</script>
<script>
  let x = $state(0);
</script>
<p>{x}</p>`,
      'src/Host.svelte': `<script>
  import { user } from './Box.svelte';
  let n = $state(0);
  const { ready } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    const check = await runTlaTs(source, 'module-script-export.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('follows default object exports into destructure', async () => {
    const root = fixture({
      'src/lib/user.ts': `export default { ready: true };
`,
      'src/Host.svelte': `<script>
  import user from "$lib/user";
  let n = $state(0);
  const { ready } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (ready) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet ready = true\b/);
    const check = await runTlaTs(source, 'default-object-export.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('declares local functions named inside destructured object inits', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  function bump() { return 1; }
  let n = $state(0);
  const { box } = { box: { bump } };
  $effect(() => {
    fetch('/x').then(() => {
      if (box) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet box = /);
    const check = await runTlaTs(source, 'destructure-fn-init.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/bump is not defined|ReferenceError/);
  });

  it('resolves imported object shorthand values in the exporting module', async () => {
    const root = fixture({
      'src/lib/user.ts': `const ready = true;
export const user = { ready };
`,
      'src/Host.svelte': `<script>
  import { user } from '$lib/user';
  const ready = false;
  let n = $state(0);
  const { ready: flag } = user;
  $effect(() => {
    fetch('/x').then(() => {
      if (flag) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\blet flag = true\b/);
    const check = await runTlaTs(source, 'imported-shorthand.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('prints computed keys and stubbed spreads in destructure inits', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  const { user } = { user: { ['a' + 'b']: 1 } };
  const { rest } = { rest: [...mystery] };
  $effect(() => {
    fetch('/x').then(() => {
      if (user || rest) n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/\.\.\.0\b/);
    const check = await runTlaTs(source, 'computed-spread.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/Property assignment expected|SyntaxError|is not iterable/);
  });

    it('opaques unknown methods on bound external objects', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  function useDom(domContext) {
    $effect(() => {
      fetch('/x').then(() => {
        if (domContext.getActiveElement()) n = 1;
      });
    });
  }
  useDom({ getActiveElement() { return null; } });
</script>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).not.toMatch(/getActiveElement\s*\(/);
    const check = await runTlaTs(source, 'opaque-member.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/is not a function|TypeError/);
  });

it('does not emit undeclared free identifier writes', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  async function load() {
    await fetch('/x');
    ghost = 1;
    n = ghost;
  }
  function edit() {
    n = 2;
  }
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'stale-write');
    expect(source).not.toMatch(/\bghost\b/);
    const check = await runTlaTs(source, 'free-write.tla.ts');
    expect(check.status, check.message).not.toBe('error');
    expect(check.message ?? '').not.toMatch(/ReferenceError/);
  });

  it('keeps attach node guards so late writes stay visible', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  function paint(node) {
    fetch('/x').then(() => {
      if (node) n = 1;
    });
  }
</script>
<div {@attach paint}></div>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'lifecycle-async');
    expect(source).toMatch(/\bif \(node\)/);
    expect(source).not.toMatch(/\bif \(0\)/);
    const check = await runTlaTs(source, 'attach-node.tla.ts');
    expect(check.status, check.message).toBe('violation');
  });

  it('keeps async parameter guards in stale-write resolves', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  async function load(data) {
    await fetch('/x');
    if (data) n = 1;
  }
  function edit() {
    n = 2;
  }
</script>
<button onclick={() => load(1)}>load</button>
<button onclick={edit}>edit</button>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'stale-write');
    expect(source).toMatch(/\bif \(data\)/);
    expect(source).not.toMatch(/\bif \(0\)/);
  });

  it('does not leak editor parameter names into later actions', async () => {
    const root = fixture({
      'src/Host.svelte': `<script>
  let n = $state(0);
  async function load() {
    await fetch('/x');
    n = 1;
  }
  function edit(token) {
    n = token;
  }
  function reset() {
    n = token;
  }
</script>
<button onclick={load}>load</button>
<button onclick={() => edit(2)}>edit</button>
<button onclick={reset}>reset</button>
<p>{n}</p>`
    });
    const source = sliceSource(root, 'stale-write');
    const reset = source.slice(source.indexOf('export const reset'));
    expect(reset).toMatch(/\bn = 0\b/);
    expect(reset).not.toMatch(/\bn = token\b/);
  });
});
