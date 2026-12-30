import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { discoverRepo } from '../src/verify/discover.ts';
import { extractAppModel, slicesOf } from '../src/verify/ir.ts';
import { emitTlaTs } from '../src/verify/emit-tla-ts.ts';
import { verifyRepo } from '../src/verify/index.ts';
import { confirmEffectAsync, confirmFindings } from '../src/verify/runtime.ts';
import type { HazardFinding, HazardKind } from '../src/types.ts';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'svelte-tla-cross-module-'));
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

function reported(findings: HazardFinding[], hazard: HazardKind): HazardFinding[] {
  return ofHazard(findings, hazard).filter((finding) => finding.verdict !== 'VERIFIED_AT_BOUNDS');
}

function editorPageFiles(options: {
  guards: boolean;
  bumpGenOnSetText: boolean;
  clearLoadingInFinally?: boolean;
}): Record<string, string> {
  const afterAwait = options.guards
    ? `      if (token !== this.gen || this.editing) return;
`
    : '';
  const setTextBody = options.bumpGenOnSetText
    ? `    this.text = next;
    this.gen += 1;`
    : `    this.text = next;`;
  const loadingField = options.clearLoadingInFinally ? `  loading = $state(false);\n` : '';
  const loadingStart = options.clearLoadingInFinally ? `    this.loading = true;\n` : '';
  const loadingFinally = options.clearLoadingInFinally
    ? `    } finally {
      this.loading = false;
    }
`
    : `    }
`;
  return {
    'src/editor.svelte.ts': `export class EditorState {
  text = $state('hi');
  editing = $state(false);
${loadingField}  gen = 0;
  snap = '';
  setEditing(next) {
    this.editing = next;
    if (!next) return;
    this.gen += 1;
    this.text = this.snap;
  }
  setText(next) {
${setTextBody}
  }
  async expand() {
    if (this.editing) return;
    const token = ++this.gen;
    this.snap = this.text;
${loadingStart}    try {
      const res = await fetch('/expand');
      const data = await res.json();
${afterAwait}      const sentence = data.content?.[0]?.text;
      if (typeof sentence !== 'string') {
        this.text = this.snap;
        return;
      }
      this.text = sentence;
    } catch {
${afterAwait}      this.text = this.snap;
${loadingFinally}  }
}
`,
    'src/Editor.svelte': `<script>
  let { editor } = $props();
  let draft = $derived(editor.text);
  function handleClick() {
    if (!editor.editing) {
      editor.setEditing(true);
      return;
    }
    editor.setText(draft);
    editor.setEditing(false);
  }
</script>
<button onclick={handleClick}>{editor.editing ? 'Done' : 'Edit'}</button>
{#if editor.editing}
  <div contenteditable="true" bind:textContent={draft}></div>
{:else}
  <p>{editor.text}</p>
{/if}`,
    'src/Page.svelte': `<script>
  import Editor from './Editor.svelte';
  import { EditorState } from './editor.svelte.ts';
  const editor = new EditorState();
</script>
<button onclick={() => editor.expand()}>Go</button>
<Editor {editor} />`
  };
}

const leakyPlayback = `export function createPlayback() {
  let timer;
  const attach = (el) => {
    const observer = new IntersectionObserver((entries) => {
      if (entries[0] && entries[0].isIntersecting) {
        timer = setTimeout(() => {
          el.textContent = 'tick';
        }, 5);
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  };
  return { attach };
}
`;

const safePlayback = `export function createPlayback() {
  let timer;
  let disposed = false;
  const attach = (el) => {
    disposed = false;
    const observer = new IntersectionObserver((entries) => {
      if (disposed) return;
      if (entries[0] && entries[0].isIntersecting) {
        timer = setTimeout(() => {
          if (!disposed) el.textContent = 'tick';
        }, 5);
      }
    });
    observer.observe(el);
    return () => {
      disposed = true;
      observer.disconnect();
      clearTimeout(timer);
    };
  };
  return { attach };
}
`;

describe('cross-module verify', () => {
  it('confirms an imported factory attach that leaks a timer', async () => {
    const root = fixture({
      'src/playback.ts': leakyPlayback,
      'src/Card.svelte': `<script>
  import { createPlayback } from './playback.ts';
  const playback = createPlayback();
</script>
<div {@attach playback.attach}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'attach-async-no-cancel');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(true);
  }, 60_000);

  it('does not confirm an imported factory attach that disposes its timer', async () => {
    const root = fixture({
      'src/playback.ts': safePlayback,
      'src/Card.svelte': `<script>
  import { createPlayback } from './playback.ts';
  const playback = createPlayback();
</script>
<div {@attach playback.attach}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel').every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(
      true
    );
  }, 60_000);

  it('flags a class $state stale write when expand has no generation guard', async () => {
    const root = fixture({
      'src/editor.svelte.ts': `export class EditorState {
  text = $state('hi');
  editing = $state(false);
  gen = $state(0);
  setEditing(next) {
    this.editing = next;
  }
  setText(next) {
    this.text = next;
  }
  async expand() {
    const res = await fetch('/expand');
    const data = await res.json();
    this.text = data.t ?? 'late';
  }
}
`,
      'src/Page.svelte': `<script>
  import { EditorState } from './editor.svelte.ts';
  const editor = new EditorState();
</script>
<p>{editor.text}</p>
<button onclick={() => editor.expand()}>go</button>
<button onclick={() => editor.setText(editor.text + '!')}>edit</button>
<button onclick={() => editor.setEditing(true)}>start-edit</button>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((finding) => finding.verdict === 'CONFIRMED_BUG' || finding.verdict === 'NEEDS_RUNTIME_CHECK')).toBe(
      true
    );
  }, 60_000);

  it('holds a class $state write when expand checks generation and editing', async () => {
    const root = fixture({
      'src/editor.svelte.ts': `export class EditorState {
  text = $state('hi');
  editing = $state(false);
  gen = $state(0);
  setEditing(next) {
    this.editing = next;
    this.gen = this.gen + 1;
  }
  setText(next) {
    this.text = next;
    this.gen = this.gen + 1;
  }
  async expand() {
    const snap = this.gen;
    const res = await fetch('/expand');
    const data = await res.json();
    if (this.editing || this.gen !== snap) return;
    this.text = data.t ?? 'late';
  }
}
`,
      'src/Page.svelte': `<script>
  import { EditorState } from './editor.svelte.ts';
  const editor = new EditorState();
</script>
<p>{editor.text}</p>
<button onclick={() => editor.expand()}>go</button>
<button onclick={() => editor.setText(editor.text + '!')}>edit</button>
<button onclick={() => editor.setEditing(true)}>start-edit</button>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
    expect(
      hits.length === 0 || hits.some((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS' || finding.verdict === 'FALSE_POSITIVE_RULED_OUT')
    ).toBe(true);
  }, 60_000);

  it('gates a class editor that only compares gen when resolve checks editing', () => {
    const root = fixture({
      'src/editor.svelte.ts': `export class EditorState {
  text = $state('hi');
  editing = $state(false);
  gen = $state(0);
  setText(next) {
    if (this.gen === 0) this.text = next;
    else this.text = next;
  }
  async expand() {
    const snap = this.gen;
    const res = await fetch('/expand');
    const data = await res.json();
    if (this.editing || this.gen !== snap) return;
    this.text = data.t ?? 'late';
  }
}
`,
      'src/Page.svelte': `<script>
  import { EditorState } from './editor.svelte.ts';
  const editor = new EditorState();
</script>
<p>{editor.text}</p>
<button onclick={() => editor.expand()}>go</button>
<button onclick={() => editor.setText(editor.text + '!')}>edit</button>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find(
      (item) => item.kind === 'stale-write' && item.cellName === 'text'
    );
    expect(slice).toBeDefined();
    const editor = slice?.kind === 'stale-write' ? slice.editors.find((item) => item.name.startsWith('setText')) : undefined;
    expect(editor).toBeDefined();
    expect(editor?.body.some((line) => /^\s*editing\s*=/.test(line))).toBe(true);
    expect(emitTlaTs(slice!)).toContain('editing =');
  });

  it('checks a parent async onClick callback without an undeclared binding', async () => {
    const root = fixture({
      'src/Child.svelte': `<script>
  let { onClick } = $props();
  function handleClick() {
    onClick();
  }
</script>
<button onclick={handleClick}>go</button>`,
      'src/Parent.svelte': `<script>
  import Child from './Child.svelte';
  let text = $state('hi');
  const handler = async () => {
    const res = await fetch('/save');
    text = await res.text();
  };
</script>
<Child onClick={handler} />
<button onclick={() => { text = text + '!'; }}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const blob = findings.map((finding) => `${finding.message} ${finding.evidence ?? ''}`).join('\n');
    expect(blob).not.toMatch(/ReferenceError/);
    expect(blob).not.toMatch(/onClick is not defined/);
    expect(findings.some((finding) => finding.hazard === 'stale-async-write')).toBe(true);
  }, 60_000);

  it('confirms an attach timer leak that starts from IntersectionObserver', async () => {
    const root = fixture({
      'src/Watch.svelte': `<script>
  function watch(el) {
    let timer;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0] && entries[0].isIntersecting) {
        const loop = () => {
          el.textContent = String((Number(el.textContent) || 0) + 1);
          timer = setTimeout(loop, 5);
        };
        timer = setTimeout(loop, 5);
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }
</script>
<div {@attach watch}></div>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Watch.svelte'));
    expect(file).toBeDefined();
    const direct = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 2,
      hazard: 'attach-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'attach'
    });
    expect(direct.verdict).toBe('CONFIRMED_BUG');
    expect(direct.evidence).toMatch(/callbacksAfterUnmount=[1-9]/);
    const confirmed = await confirmFindings(root, files, [
      {
        file: file!.file,
        line: 2,
        hazard: 'attach-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'attach starts async work that can finish after teardown (noLateAfterDestroy)'
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/callbacksAfterUnmount=[1-9]/);
  }, 60_000);

  it('drives form submit and a bound edit while fetch is held', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let email = $state('');
  let loading = $state(false);
  const handleSubmit = async (event) => {
    event.preventDefault();
    if (loading) return;
    loading = true;
    try {
      const res = await fetch('/subscribe', { method: 'POST' });
      if (!res.ok) return;
      email = '';
    } finally {
      loading = false;
    }
  };
</script>
<form onsubmit={handleSubmit}>
  <input bind:value={email} required />
  <button type="submit" disabled={loading}>Subscribe</button>
</form>
<p>{email}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    const evidence = hits.map((finding) => finding.evidence ?? '').join('\n');
    expect(evidence).not.toMatch(/fetchCalls=0/);
    expect(evidence).not.toMatch(/edits=0/);
    expect(hits.some((finding) => finding.verdict === 'CONFIRMED_BUG' || finding.verdict === 'FALSE_POSITIVE_RULED_OUT')).toBe(
      true
    );
  }, 60_000);

  it('confirms a class expand that overwrites text when token and editing guards are missing', async () => {
    const root = fixture(editorPageFiles({ guards: false, bumpGenOnSetText: false }));
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(true);
  }, 60_000);

  it('does not confirm a guarded class expand and prefers a bounds pass for the gated text cell', async () => {
    const root = fixture(editorPageFiles({ guards: true, bumpGenOnSetText: false }));
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
    expect(hits.some((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS')).toBe(true);
    expect(hits.every((finding) => finding.verdict !== 'FALSE_POSITIVE_RULED_OUT')).toBe(true);
  }, 60_000);

  it('verifies a guarded class expand whose finally writes a different cell', async () => {
    const root = fixture(editorPageFiles({ guards: true, bumpGenOnSetText: false, clearLoadingInFinally: true }));
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
    expect(hits.some((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS')).toBe(true);
    expect(hits.every((finding) => finding.verdict !== 'FALSE_POSITIVE_RULED_OUT')).toBe(true);
  }, 60_000);

  it('verifies a guarded class expand when setText also bumps the generation', async () => {
    const root = fixture(editorPageFiles({ guards: true, bumpGenOnSetText: true }));
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS')).toBe(true);
  }, 60_000);

  it('confirms an attach that starts animate on an element and returns no cleanup', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let { animate } = $props();
  const attach = (el) => {
    animate(el);
  };
</script>
<div {@attach attach}></div>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Card.svelte'));
    expect(file).toBeDefined();
    const finding: HazardFinding = {
      file: file!.file,
      line: 6,
      hazard: 'attach-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'attach starts async work that can finish after teardown (noLateAfterDestroy)'
    };
    const direct = await confirmEffectAsync(root, file, finding);
    expect(direct.verdict).toBe('CONFIRMED_BUG');
    const confirmed = await confirmFindings(root, files, [finding]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
  }, 60_000);

  it('does not confirm an attach that returns the animate cleanup', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let { animate } = $props();
  const attach = (el) => {
    return animate(el);
  };
</script>
<div {@attach attach}></div>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Card.svelte'));
    expect(file).toBeDefined();
    const finding: HazardFinding = {
      file: file!.file,
      line: 6,
      hazard: 'attach-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'attach starts async work that can finish after teardown (noLateAfterDestroy)'
    };
    const direct = await confirmEffectAsync(root, file, finding);
    expect(direct.verdict).not.toBe('CONFIRMED_BUG');
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel').every((item) => item.verdict !== 'CONFIRMED_BUG')).toBe(true);
  }, 60_000);

  it('extracts circular imported helpers that eventually await', () => {
    const root = fixture({
      'src/worker.ts': `import { get } from 'svelte/store';
export async function startWorker() {
  get;
  await Promise.resolve();
}
`,
      'src/queue.ts': `import { get } from 'svelte/store';
import { schedule } from './scheduler.ts';
export function itemDone() {
  get;
  schedule();
}
`,
      'src/scheduler.ts': `import { get } from 'svelte/store';
import { itemDone } from './queue.ts';
import { startWorker } from './worker.ts';
export function schedule() {
  get;
  itemDone();
  startWorker();
}
`,
      'src/App.svelte': `<script>
  import { schedule } from './scheduler.ts';
  schedule();
</script>`
    });
    const model = extractAppModel(discoverRepo(root));
    expect(model.errors.filter((error) => error.includes('extract failed'))).toEqual([]);
  });
});
