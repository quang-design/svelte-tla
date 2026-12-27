import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { discoverRepo } from '../src/verify/discover.ts';
import { extractAppModel } from '../src/verify/ir.ts';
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
