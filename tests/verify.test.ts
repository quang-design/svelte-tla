import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { verifyRepo } from '../src/verify/index.ts';
import { discoverRepo } from '../src/verify/discover.ts';
import { detectHazards } from '../src/verify/hazards.ts';
import { confirmEffectAsync, confirmFindings } from '../src/verify/runtime.ts';
import { extractAppModel, slicesOf } from '../src/verify/ir.ts';
import { emitTlaTs } from '../src/verify/emit-tla-ts.ts';
import { runTlaTs } from '../src/verify/tla-check.ts';
import type { HazardFinding, HazardKind } from '../src/types.ts';

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'svelte-tla-verify-'));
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

describe('verifyRepo', () => {
  it('confirms async onMount cleanup from the AST line', async () => {
    const root = fixture({
      'src/Timer.svelte': `<script>
  import { onMount } from 'svelte';
  let n = $state(0);
  onMount(async () => {
    const id = setInterval(() => n++, 10);
    return () => clearInterval(id);
  });
</script>
<p>{n}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'async-onmount-cleanup');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.file).toBe('src/Timer.svelte');
    expect(hits[0]?.line).toBe(4);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(hits[0]?.contract).toContain('index-client.js');
  });

  it('ignores a synchronous onMount cleanup', async () => {
    const root = fixture({
      'src/Timer.svelte': `<script>
  import { onMount } from 'svelte';
  onMount(() => {
    const id = setInterval(() => {}, 10);
    return () => clearInterval(id);
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'async-onmount-cleanup')).toHaveLength(0);
  });

  it('confirms an $effect that reads and writes the same $state', async () => {
    const root = fixture({
      'src/Cycle.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    n = n + 1;
  });
</script>
<p>{n}</p>`
    });
    const { findings, exit } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-cycle');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.line).toBe(3);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(exit).toBe(1);
  });

  it('does not flag an $effect that writes state it does not read', async () => {
    const root = fixture({
      'src/Offsets.svelte': `<script>
  let containerWidth = $state(0);
  let leftOffsets = $state([]);
  $effect(() => {
    leftOffsets = [containerWidth];
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'effect-cycle')).toHaveLength(0);
  });

  it('flags async $effect work without a cancel guard', async () => {
    const root = fixture({
      'src/Search.svelte': `<script>
  let q = $state('');
  let hits = $state([]);
  $effect(() => {
    fetch('/search?q=' + q).then((res) => res.json()).then((data) => {
      hits = data;
    });
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.line).toBe(4);
    expect(hits[0]?.verdict).toBe('NEEDS_RUNTIME_CHECK');
  });

  it('confirms an async $effect that leaks a late getUserMedia stream', async () => {
    const root = fixture({
      'src/LeakyMic.svelte': `<script>
  let { active = true, onStreamReady } = $props();
  let stream = $state(null);
  $effect(() => {
    if (!active) return;
    navigator.mediaDevices.getUserMedia({ audio: true }).then((next) => {
      stream = next;
      onStreamReady?.(next);
    });
    return () => {
      if (stream) stream.getTracks().forEach((track) => track.stop());
    };
  });
</script>
<p>{stream ? 'live' : 'idle'}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(hits[0]?.evidence).toContain('stopCalls=0');
  });

  it('rules out an async $effect that cancels a late getUserMedia stream', async () => {
    const root = fixture({
      'src/GuardedMic.svelte': `<script>
  let { active = true, onStreamReady } = $props();
  let stream = $state(null);
  $effect(() => {
    if (!active) return;
    let cancelled = false;
    navigator.mediaDevices.getUserMedia({ audio: true }).then((next) => {
      if (cancelled) {
        next.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = next;
      onStreamReady?.(next);
    });
    return () => {
      cancelled = true;
      if (stream) stream.getTracks().forEach((track) => track.stop());
    };
  });
</script>
<p>{stream ? 'live' : 'idle'}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((entry) => entry.file === 'src/GuardedMic.svelte');
    expect(file).toBeDefined();
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/GuardedMic.svelte',
        line: 5,
        hazard: 'effect-async-no-cancel',
        contract: 'effect',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: '$effect starts async work without a stale-run cancel or token guard'
      }
    ]);
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]?.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
  });

  it('confirms live-waveform async effect when the shadcn-svelte checkout is present', async () => {
    const repo = 'evals/.cache/shadcn-svelte';
    const live = join(repo, 'docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte');
    if (!existsSync(live)) return;
    const { findings } = await verifyRepo(repo);
    const hits = findings.filter(
      (finding) =>
        finding.file.endsWith('live-waveform.svelte') &&
        finding.hazard === 'effect-async-no-cancel' &&
        finding.verdict !== 'VERIFIED_AT_BOUNDS'
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(true);
    expect(hits.some((finding) => finding.evidence?.includes('stopCalls=0'))).toBe(true);
  }, 30000);

  it('does not flag async $effect work that cancels stale runs', async () => {
    const root = fixture({
      'src/Search.svelte': `<script>
  let q = $state('');
  let hits = $state([]);
  $effect(() => {
    let cancelled = false;
    fetch('/search?q=' + q).then((res) => res.json()).then((data) => {
      if (!cancelled) hits = data;
    });
    return () => {
      cancelled = true;
    };
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'effect-async-no-cancel')).toHaveLength(0);
  });

  it('flags {@attach} async work without a cancel guard', async () => {
    const root = fixture({
      'src/LeakyAttach.svelte': `<script>
  function paint(node) {
    fetch('/frame').then(() => {
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'attach-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict === 'CONFIRMED_BUG' || hits[0]?.verdict === 'NEEDS_RUNTIME_CHECK').toBe(true);
  });

  it('confirms {@attach} fetch leak that mutates after unmount', async () => {
    const root = fixture({
      'src/LeakyAttachFetch.svelte': `<script>
  let { onStreamReady } = \$props();
  function paint(_node) {
    fetch('/frame').then(() => {
      onStreamReady?.({ getTracks: () => [] });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'attach-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('rules out {@attach} async work that cancels on teardown', async () => {
    const root = fixture({
      'src/SafeAttach.svelte': `<script>
  function paint(node) {
    let cancelled = false;
    fetch('/frame').then(() => {
      if (!cancelled) node.textContent = 'ok';
    });
    return () => {
      cancelled = true;
    };
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
  });

  it('rules out {@attach} that clears timers on teardown', async () => {
    const root = fixture({
      'src/TimerAttach.svelte': `<script>
  function tick(node) {
    const id = setTimeout(() => {
      node.textContent = 'tick';
    }, 0);
    return () => clearTimeout(id);
  }
</script>
<div {@attach tick}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
  });

  it('confirms {@attach} timer leak after unmount', async () => {
    const root = fixture({
      'src/TimerLeak.svelte': `<script>
  function tick(node) {
    setTimeout(() => {
      node.textContent = 'late';
    }, 0);
    return () => {};
  }
</script>
<div {@attach tick}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'attach-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('flags {@attach} async work reached only through a helper', async () => {
    const root = fixture({
      'src/HelperAttach.svelte': `<script>
  let visible = false;
  let loopTimer;
  function play() {
    Promise.resolve().then(() => {
      if (visible) loopTimer = setTimeout(play, 5);
    });
  }
  function autoplay(el) {
    const observer = new IntersectionObserver((entries) => {
      visible = entries[0].isIntersecting;
      if (visible) play();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(loopTimer);
    };
  }
</script>
<div {@attach autoplay}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'attach-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('rules out {@attach} helper async that sets a dispose gate on teardown', async () => {
    const root = fixture({
      'src/HelperSafe.svelte': `<script>
  let visible = false;
  let disposed = false;
  let loopTimer;
  function play() {
    if (disposed) return;
    Promise.resolve().then(() => {
      if (disposed || !visible) return;
      loopTimer = setTimeout(play, 5);
    });
  }
  function autoplay(el) {
    disposed = false;
    const observer = new IntersectionObserver((entries) => {
      if (disposed) return;
      visible = entries[0].isIntersecting;
      if (visible) play();
    });
    observer.observe(el);
    return () => {
      disposed = true;
      visible = false;
      observer.disconnect();
      clearTimeout(loopTimer);
    };
  }
</script>
<div {@attach autoplay}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
  });

  it('confirms a late async write over an editable $state', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  const onTextChange = (next) => {
    text = next;
  };
  const onWordClick = async () => {
    const snap = text;
    const res = await fetch('/expand');
    const data = await res.json();
    text = data.t ?? snap;
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => onTextChange(text + '!')}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('flags a late async write when the editor skips the generation bump', async () => {
    const root = fixture({
      'src/ExpandSafe.svelte': `<script>
  let text = \$state('hi');
  let editing = false;
  let expandGen = 0;
  const onTextChange = (next) => {
    text = next;
  };
  const onEditingChange = (next) => {
    editing = next;
    expandGen += 1;
  };
  const onWordClick = async () => {
    if (editing) return;
    const token = ++expandGen;
    const snap = text;
    const res = await fetch('/expand');
    if (token !== expandGen || editing) return;
    const data = await res.json();
    if (token !== expandGen || editing) return;
    text = data.t ?? snap;
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => onEditingChange(true)}>start-edit</button>
<button onclick={() => onTextChange(text + '!')}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.contract).toBe('noStaleOverwrite');
  });

  it('does not confirm a carousel-like live-ref cleanup', async () => {
    const root = fixture({
      'src/Carousel.svelte': `<script>
  let api = $state({
    off() {
      globalThis.__svelteTlaCarouselOff = true;
    }
  });
  $effect(() => {
    return () => {
      api.off();
    };
  });
</script>
<div data-slot="carousel"></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-cleanup-stale-ref');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
    expect(hits[0]?.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
    expect(hits[0]?.line).toBe(7);
  });

  it('does not flag cleanup that only closes over effect locals', async () => {
    const root = fixture({
      'src/Interval.svelte': `<script>
  let n = $state(0);
  $effect(() => {
    const id = setInterval(() => n++, 10);
    return () => clearInterval(id);
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'effect-cleanup-stale-ref')).toHaveLength(0);
  });

  it('confirms createSubscriber without teardown', async () => {
    const root = fixture({
      'src/sub.svelte.ts': `import { createSubscriber } from 'svelte/reactivity';

export function watch(target: EventTarget) {
  return createSubscriber((update) => {
    target.addEventListener('change', update);
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'create-subscriber-lifecycle');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.file).toBe('src/sub.svelte.ts');
    expect(hits[0]?.line).toBe(4);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('accepts createSubscriber that returns teardown', async () => {
    const root = fixture({
      'src/sub.svelte.ts': `import { createSubscriber } from 'svelte/reactivity';

export function watch(target: EventTarget) {
  return createSubscriber((update) => {
    target.addEventListener('change', update);
    return () => target.removeEventListener('change', update);
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'create-subscriber-lifecycle')).toHaveLength(0);
  });

  it('confirms $derived that writes $state', async () => {
    const root = fixture({
      'src/Bad.svelte': `<script>
  let n = $state(0);
  let d = $derived.by(() => {
    n += 1;
    return n;
  });
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'derived-side-effect');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.line).toBe(3);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a derived write after a legacy component has mounted', async () => {
    const legacy = fixture({
      'src/Legacy.svelte': `<p>legacy</p>`
    });
    await verifyRepo(legacy);
    const { mount, unmount, flushSync } = await import('svelte');
    const { ensureDom } = await import('../src/harness/runtime.ts');
    const { createCompiler } = await import('../src/eval/compile-repo.ts');
    await ensureDom();
    const href = createCompiler(legacy).emit(join(legacy, 'src/Legacy.svelte'));
    const mod = (await import(href)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target });
    flushSync();
    unmount(instance);
    target.remove();

    const root = fixture({
      'src/Bad.svelte': `<script>
  let n = $state(0);
  let d = $derived.by(() => {
    n += 1;
    return n;
  });
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'derived-side-effect');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not flag a pure $derived', async () => {
    const root = fixture({
      'src/Ok.svelte': `<script>
  let n = $state(0);
  let d = $derived(n + 1);
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not confirm a guarded $effect that reads and writes the same $state', async () => {
    const root = fixture({
      'src/Guarded.svelte': `<script>
  let count = $state(2);
  let stepStates = $state([]);
  $effect(() => {
    if (stepStates.length !== count) {
      stepStates = Array.from({ length: count }, () => 0);
    }
  });
</script>
<p>{stepStates.length}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-cycle');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).not.toBe('CONFIRMED_BUG');
    expect(hits[0]?.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
  });

  it('does not confirm a cycle when the user file cannot be mounted', async () => {
    const root = fixture({
      'src/Broken.svelte': `<script>
  import { missing } from './does-not-exist.js';
  let n = $state(0);
  $effect(() => {
    n = n + 1;
  });
</script>
<p>{missing}{n}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-cycle');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
  });

  it('does not flag $derived that builds a local array or calls a value-returning set', async () => {
    const root = fixture({
      'src/Months.svelte': `<script>
  let placeholder = $state({
    month: 1,
    set({ month }) {
      return { month, set: this.set };
    }
  });
  let items = $derived.by(() => {
    const date = placeholder.set({ month: 3 });
    const months = [];
    months.push({ value: date.month, label: String(date.month) });
    return months;
  });
</script>
<p>{items.length}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived whose mutation lives in a deferred callback', async () => {
    const root = fixture({
      'src/Deferred.svelte': `<script>
  let n = $state(0);
  let d = $derived.by(() => {
    const apply = () => {
      n = 1;
    };
    return apply;
  });
</script>
<p>{typeof d}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived that calls a local helper which writes the DOM', async () => {
    const root = fixture({
      'src/Helper.svelte': `<script>
  let mode = $state('dark');
  let current = $derived.by(() => {
    function update() {
      document.documentElement.classList.add(mode);
    }
    update();
    return mode;
  });
</script>
<p>{current}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived that writes the DOM while computing', async () => {
    const root = fixture({
      'src/Theme.svelte': `<script>
  let mode = $state('dark');
  let current = $derived.by(() => {
    document.documentElement.classList.add(mode);
    document.documentElement.style.colorScheme = mode;
    return mode;
  });
</script>
<p>{current}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('flags $derived that writes $state inside Array.from', async () => {
    const root = fixture({
      'src/From.svelte': `<script>
  let n = $state(0);
  let d = $derived.by(() => {
    return Array.from({ length: 1 }, () => {
      n = 1;
      return n;
    });
  });
</script>
<p>{d[0]}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(1);
  });

  it('does not flag $derived that writes $state inside untrack', async () => {
    const root = fixture({
      'src/Untrack.svelte': `<script>
  let n = $state(0);
  let d = $derived.by(() => {
    untrack(() => {
      n = 1;
    });
    return n;
  });
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('confirms an $effect cycle in a .svelte.ts module', async () => {
    const root = fixture({
      'src/cycle.svelte.ts': `let n = $state(0);
$effect.root(() => {
  $effect(() => {
    n = n + 1;
  });
});
export function read() { return n; }
`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-cycle');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a $derived write in a .svelte.ts module', async () => {
    const root = fixture({
      'src/derived.svelte.ts': `let n = $state(0);
let d = $derived.by(() => {
  n += 1;
  return n;
});
export function read() { return d; }
`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'derived-side-effect');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('discovers Kit route files and confirms a swallowed redirect', async () => {
    const root = fixture({
      'src/routes/+page.server.ts': `import { redirect } from '@sveltejs/kit';

export function load() {
  try {
    redirect(303, '/login');
  } catch {
    return { ok: false };
  }
}
`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'kit-redirect-swallowed');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.file).toBe('src/routes/+page.server.ts');
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not flag a redirect catch that rethrows isRedirect', async () => {
    const root = fixture({
      'src/routes/+page.server.ts': `import { redirect, isRedirect } from '@sveltejs/kit';

export function load() {
  try {
    redirect(303, '/login');
  } catch (e) {
    if (isRedirect(e)) throw e;
    return { ok: false };
  }
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'kit-redirect-swallowed')).toHaveLength(0);
  });

  it('confirms module-level $state leaking across two SSR renders', async () => {
    const root = fixture({
      'src/Leak.svelte': `<script module>
  let n = $state(0);
</script>
<script>
  n += 1;
</script>
<p>{n}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'module-ssr-leak');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(hits[0]?.evidence).toContain('SSR render()');
  });

  it('flags module-level $state in a server load', async () => {
    const root = fixture({
      'src/routes/+page.server.ts': `let user = $state(null);

export function load() {
  return { user };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'kit-shared-module-state').length).toBeGreaterThan(0);
  });

  it('flags async beforeNavigate that cancels after await', async () => {
    const root = fixture({
      'src/routes/+page.svelte': `<script>
  import { beforeNavigate } from '$app/navigation';
  beforeNavigate(async (navigation) => {
    await Promise.resolve();
    navigation.cancel();
  });
</script>
<p>page</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'kit-async-beforenavigate');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('rules out async beforeNavigate that never calls cancel', async () => {
    const root = fixture({
      'src/routes/+page.svelte': `<script>
  import { beforeNavigate } from '$app/navigation';
  beforeNavigate(async ({ to }) => {
    await Promise.resolve();
    if (to?.url) location.href = to.url.href;
  });
</script>
<p>page</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'kit-async-beforenavigate');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
  });

  it('flags a load that caches data in module state', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;

export async function load() {
  if (!cached) cached = { n: 1 };
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('discovers Kit layout and endpoint files', async () => {
    const { discoverRepo } = await import('../src/verify/discover.ts');
    const root = fixture({
      'src/routes/+layout.ts': `export function load() { return {}; }\n`,
      'src/routes/+layout.server.ts': `export function load() { return {}; }\n`,
      'src/routes/+server.ts': `export function GET() { return new Response('ok'); }\n`,
      'src/hooks.server.ts': `export async function handle({ event, resolve }) { return resolve(event); }\n`,
      'src/routes/+layout.svelte': `<p>layout</p>\n`,
      'src/routes/+page.svelte': `<p>page</p>\n`
    });
    const files = discoverRepo(root).map((file) => file.file).sort();
    expect(files).toEqual([
      'src/hooks.server.ts',
      'src/routes/+layout.server.ts',
      'src/routes/+layout.svelte',
      'src/routes/+layout.ts',
      'src/routes/+page.svelte',
      'src/routes/+server.ts'
    ]);
  });

  it('confirms $derived that mutates $state inside forEach', async () => {
    const root = fixture({
      'src/Each.svelte': `<script>
  let n = $state(0);
  let d = $derived.by(() => {
    [1].forEach(() => {
      n += 1;
    });
    return n;
  });
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'derived-side-effect');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not treat $props type names as reactive bindings', async () => {
    const root = fixture({
      'src/Typed.svelte': `<script lang="ts">
  let { label }: { label?: string; value?: unknown } = $props();
  const formatted = $derived.by(() => {
    let value: unknown;
    value = label;
    return value;
  });
</script>
<p>{formatted}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived that pops a split temporary or sorts a filtered copy', async () => {
    const root = fixture({
      'src/Pop.svelte': `<script>
  let file = $state({ target: 'a.svelte' });
  let items = $state([{ n: 2 }, { n: 1 }]);
  const language = $derived(file?.target?.split('.').pop() ?? 'svelte');
  const ordered = $derived(items.filter((item) => item.n > 0).sort((a, b) => a.n - b.n));
</script>
<p>{language}{ordered.length}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived that builds a local object or set', async () => {
    const root = fixture({
      'src/Build.svelte': `<script>
  import { SvelteSet } from 'svelte/reactivity';
  let items = $state(['a', 'b']);
  const grouped = $derived.by(() => {
    return items.reduce((acc, item) => {
      if (!acc[item]) acc[item] = [];
      acc[item].push(item);
      return acc;
    }, {});
  });
  const seen = $derived.by(() => {
    const next = new SvelteSet();
    for (const item of items) next.add(item);
    return next;
  });
</script>
<p>{Object.keys(grouped).length}{seen.size}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag an async load that only redirects or reads locals', async () => {
    const root = fixture({
      'src/routes/+page.server.ts': `import { redirect } from '@sveltejs/kit';

export async function load({ locals }) {
  if (!locals.user) redirect(303, '/login');
  return { user: locals.user };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not flag $derived that writes the DOM through a local element alias', async () => {
    const root = fixture({
      'src/Alias.svelte': `<script>
  let mode = $state('dark');
  let current = $derived.by(() => {
    const htmlEl = document.documentElement;
    htmlEl.classList.add(mode);
    htmlEl.style.colorScheme = mode;
    return mode;
  });
</script>
<p>{current}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag mode-watcher document.documentElement.classList.add inside $derived', async () => {
    const root = fixture({
      'src/ModeWatcher.svelte': `<script>
  let mode = $state('dark');
  let current = $derived.by(() => {
    document.documentElement.classList.add(mode);
    return mode;
  });
</script>
<p>{current}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived that mutates a local array, typed copy, or popped ticks', async () => {
    const root = fixture({
      'src/LocalMut.svelte': `<script>
  let values = $state([3, 1, 2]);
  const ordered = $derived.by(() => {
    const copy = [...values];
    copy.push(0);
    copy.pop();
    return copy;
  });
  const sorted = $derived.by(() => Float64Array.from(values).sort());
  const lastTick = $derived.by(() => {
    const tickVals = [...values];
    return tickVals.pop();
  });
</script>
<p>{ordered.length}{sorted.length}{lastTick}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('does not flag $derived that assigns a plain outer let', async () => {
    const root = fixture({
      'src/PlainLet.svelte': `<script>
  let n = $state(0);
  let cache = 0;
  let d = $derived.by(() => {
    cache = n;
    return cache;
  });
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(0);
  });

  it('flags $derived that writes a class field $state', async () => {
    const root = fixture({
      'src/Field.svelte': `<script>
  class Counter {
    version = $state(0);
  }
  const counter = new Counter();
  let d = $derived.by(() => {
    counter.version = 1;
    return counter.version;
  });
</script>
<p>{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'derived-side-effect')).toHaveLength(1);
  });

  it('treats cleanup as live-ref when the effect snapshots an unrelated prop', async () => {
    const root = fixture({
      'src/Anim.svelte': `<script>
  let { barCount = 1 } = $props();
  let volumeAnimationId = 0;
  $effect(() => {
    const bands = barCount;
    volumeAnimationId = bands;
    return () => {
      volumeAnimationId = 0;
    };
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'effect-cleanup-stale-ref');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
  });

  it('confirms createSubscriber on a class field that closes over a private field', async () => {
    const root = fixture({
      'src/Persisted.svelte.ts': `import { createSubscriber } from 'svelte/reactivity';

export class Persisted {
  #key = 'k';
  subscribe = createSubscriber((update) => {
    if (this.#key) update();
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'create-subscriber-lifecycle');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('rules out createSubscriber teardown on a class with private fields', async () => {
    const root = fixture({
      'src/Persisted.svelte.ts': `import { createSubscriber } from 'svelte/reactivity';

export class Persisted {
  #key = 'k';
  subscribe = createSubscriber((update) => {
    if (this.#key) update();
    return () => {};
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'create-subscriber-lifecycle')).toHaveLength(0);
  });

  it('skips an unreadable or unparsable file instead of crashing verify', async () => {
    const root = fixture({
      'src/Ok.svelte': `<script>
  let n = $state(0);
</script>
<p>{n}</p>`,
      'src/Broken.svelte': `<script>
  let n = $state(0);
`
    });
    const { findings } = await verifyRepo(root);
    expect(findings.every((finding) => finding.file !== 'src/Broken.svelte')).toBe(true);
  });

  it('does not flag module $state in a .svelte.ts module that is only written from methods', async () => {
    const root = fixture({
      'src/keyboard.svelte.ts': `let isUsingKeyboard = $state(false);

export class Keyboard {
  set current(value: boolean) {
    isUsingKeyboard = value;
  }
  get current() {
    return isUsingKeyboard;
  }
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'module-ssr-leak')).toHaveLength(0);
  });

  it('reports tla-ts engine and a non-empty trace for an attach async leak', async () => {
    const root = fixture({
      'src/LeakyAttachFetch.svelte': `<script>
  let { onStreamReady } = \$props();
  function paint(_node) {
    fetch('/frame').then(() => {
      onStreamReady?.({ getTracks: () => [] });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'attach-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.contract).toBe('noLateAfterDestroy');
    expect(hits[0]?.trace?.length).toBeGreaterThan(0);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('reports tla-ts engine and a non-empty trace for a stale async write', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  const onTextChange = (next) => {
    text = next;
  };
  const onWordClick = async () => {
    const snap = text;
    const res = await fetch('/expand');
    const data = await res.json();
    text = data.t ?? snap;
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => onTextChange(text + '!')}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.contract).toBe('noStaleOverwrite');
    expect(hits[0]?.trace?.length).toBeGreaterThan(0);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('flags a cross-file callback writer with no bind and no edit-style name', async () => {
    const root = fixture({
      'src/Child.svelte': `<script>
  let { onDone } = \$props();
  const go = async () => {
    const res = await fetch('/done');
    const data = await res.text();
    onDone?.(data);
  };
</script>
<button onclick={() => go()}>go</button>`,
      'src/Parent.svelte': `<script>
  import Child from './Child.svelte';
  let text = \$state('hi');
</script>
<Child onDone={(next) => { text = next }} />
<button onclick={() => { text = text + '!'; }}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits.some((finding) => finding.file === 'src/Parent.svelte')).toBe(true);
  });

  it('flags a stale write through a shared store', async () => {
    const root = fixture({
      'src/text.svelte.ts': `import { writable } from 'svelte/store';
export const text = writable('hi');
`,
      'src/Page.svelte': `<script>
  import { text } from './text.svelte.ts';
  let value = \$state('hi');
  text.subscribe((next) => {
    value = next;
  });
  const edit = () => {
    text.set(value + '!');
  };
  const load = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    text.set(data.t ?? 'late');
  };
</script>
<button onclick={() => load()}>go</button>
<button onclick={() => edit()}>edit</button>
<p>{value}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
  });

  it('flags a stale write through context dataflow', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  import { setContext } from 'svelte';
  import { writable } from 'svelte/store';
  const bag = writable('hi');
  setContext('bag', bag);
  let value = \$state('hi');
  bag.subscribe((next) => {
    value = next;
  });
  const edit = () => {
    bag.set(value + '!');
  };
  const load = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    bag.set(data.t ?? 'late');
  };
</script>
<button onclick={() => load()}>go</button>
<button onclick={() => edit()}>edit</button>
<p>{value}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
  });

  it('flags lifecycle async work started through a dynamic import', async () => {
    const root = fixture({
      'src/late.js': `export function apply(node) {
  node.textContent = 'late';
}
`,
      'src/Dyn.svelte': `<script>
  function paint(node) {
    import('./late.js').then((mod) => {
      mod.apply(node);
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'attach-async-no-cancel');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.trace?.length).toBeGreaterThan(0);
  });

  it('models an unknown external package call as opaque async', async () => {
    const root = fixture({
      'src/External.svelte': `<script>
  import { work } from 'some-external-pkg';
  let n = \$state(0);
  \$effect(() => {
    work().then(() => {
      n = 1;
    });
  });
</script>
<p>{n}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'effect-async-no-cancel');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.trace?.some((step) => step.action === 'effect' || step.action === 'effectThen')).toBe(true);
  });

  it('does not report a last-write-wins opt-out', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  const onTextChange = (next) => {
    text = next;
  };
  const onWordClick = async () => {
    const snap = text;
    const res = await fetch('/expand');
    const data = await res.json();
    // svelte-tla-ignore: last-write-wins
    text = data.t ?? snap;
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => onTextChange(text + '!')}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write')).toHaveLength(0);
  });

  it('flags a synthetic form half-apply', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    try {
      throw new Error('mid');
    } catch {
      return;
    }
    second = 1;
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'form-half-apply');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.contract).toBe('noHalfAppliedForm');
    expect(hits[0]?.trace?.length).toBeGreaterThan(0);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('emits source names and source conditions from the keep fixture', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    let keep = true;
    fetch('/x').then(() => {
      if (!keep) return;
      node.textContent = 'late';
    });
    return () => { keep = false; };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root)))[0];
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('keep');
    expect(source).toContain('if (!keep)');
    expect(source).toContain('paint');
    expect(source).toContain('paintCleanup');
    expect(source).toContain('paintThen');
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
    expect(ofHazard(findings, 'attach-async-no-cancel').some((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS')).toBe(
      true
    );
  });

  it('flags the fake cancel fixture whose continuation never reads cancelled', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    let cancelled = false;
    fetch('/x').then(() => {
      node.textContent = 'late';
    });
    return () => { cancelled = true; };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const thenBody = source.slice(source.indexOf('paintThen'));
    expect(thenBody.includes('cancelled')).toBe(false);
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'attach-async-no-cancel');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.contract).toBe('noLateAfterDestroy');
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('keeps cleanup writes out of paint start for a cancelled guard', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    let cancelled = false;
    fetch('/x').then(() => {
      if (cancelled) return;
      node.textContent = 'late';
    });
    return () => { cancelled = true; };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const start = source.slice(source.indexOf('export const paint ='), source.indexOf('export const paintCleanup'));
    const thenBody = source.slice(source.indexOf('export const paintThen'));
    expect(thenBody).toContain('if (cancelled)');
    expect(start.includes('cancelled = true')).toBe(false);
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
    expect(ofHazard(findings, 'attach-async-no-cancel').some((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS')).toBe(
      true
    );
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Card.svelte',
        line: 11,
        hazard: 'attach-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'attach starts async work that can finish after teardown (noLateAfterDestroy)',
        engine: 'tla-ts',
        trace: [
          { action: 'paint', state: {} },
          { action: 'paintCleanup', state: {} },
          { action: 'paintThen', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('FALSE_POSITIVE_RULED_OUT');
  });

  it(
    'does not confirm a guarded load from matching JSON and a let binding',
    async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
let gen = 0;
export async function load({ fetch }) {
  const token = ++gen;
  const res = await fetch('/data');
  const data = await res.json();
  if (token !== gen) return cache;
  cache = data;
  return cache;
}
`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/routes/+page.ts',
        line: 3,
        hazard: 'kit-stale-load',
        contract: 'noStaleNavApply',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'load can apply after a newer navigation (noStaleNavApply)',
        engine: 'tla-ts',
        trace: [
          { action: 'load', state: {} },
          { action: 'navigate', state: {} },
          { action: 'loadResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'kit-stale-load').every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
  },
    30_000
  );

  it('does not confirm a load whose stale apply cannot be observed', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
export async function load({ fetch }) {
  const res = await fetch('/data');
  cache = await res.json();
  return { ok: true };
}
`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/routes/+page.ts',
        line: 2,
        hazard: 'kit-stale-load',
        contract: 'noStaleNavApply',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'load can apply after a newer navigation (noStaleNavApply)',
        engine: 'tla-ts',
        trace: [
          { action: 'load', state: {} },
          { action: 'navigate', state: {} },
          { action: 'loadResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('NEEDS_RUNTIME_CHECK');
  });

  it('does not confirm a compensated form from digits in the rendered text', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(2);
  let second = \$state(3);
  const save = async () => {
    await fetch('/save');
    first = 0;
    second = 1;
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Form.svelte',
        line: 4,
        hazard: 'form-half-apply',
        contract: 'noHalfAppliedForm',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async form writes first, second without failure compensation (noHalfAppliedForm)',
        engine: 'tla-ts',
        trace: [
          { action: 'save', state: {} },
          { action: 'saveResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
    const { findings } = await verifyRepo(root);
    expect(ofHazard(findings, 'form-half-apply').every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
  });

  it('flags a load that writes module state after await', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
export async function load({ fetch }) {
  const res = await fetch('/data');
  cache = await res.json();
  return cache;
}
`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'kit-stale-load');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.contract).toBe('noStaleNavApply');
    expect(hits[0]?.trace?.length).toBeGreaterThan(0);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('reports extract failure when a continuation cannot be printed', async () => {
    const root = fixture({
      'src/Search.svelte': `<script>
  let hits = $state([]);
  $effect(() => {
    fetch('/search').then(() => {
      done: hits = [];
    });
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    const failed = findings.filter((finding) => finding.message === 'extract failed');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]?.file).toBe('src/Search.svelte');
    expect(failed[0]?.line).toBeGreaterThan(1);
    expect(findings.some((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS' && finding.file === 'src/Search.svelte')).toBe(
      false
    );
  });

  it('reports tla-ts check failure when the emitted model cannot run', async () => {
    const root = fixture({
      'src/Search.svelte': `<script>
  let hits = $state(0);
  $effect(() => {
    fetch('/search').then(() => {
      if (hits()) hits = 1;
    });
  });
</script>`
    });
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => finding.message.startsWith('tla-ts check failed'))).toBe(true);
  });

  it('flags a continuation that writes and then returns', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      node.textContent = 'late';
      return;
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel').length).toBeGreaterThan(0);
  });

  it('flags a form that leaves a later cell unchanged', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let a = \$state(0);
  let b = \$state(0);
  let c = \$state(0);
  const save = async () => {
    await fetch('/save');
    a = 1;
    b = 1;
    return;
    c = 1;
  };
</script>
<button onclick={() => save()}>save</button>
<p>{a}{b}{c}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('flags a stale write whose only editor is a bind input', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  const go = async () => {
    const res = await fetch('/expand');
    text = await res.text();
  };
</script>
<input bind:value={text} />
<button onclick={() => go()}>go</button>
<p>{text}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'stale-write');
    expect(slice).toBeDefined();
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write').length).toBeGreaterThan(0);
  });

  it('extracts exported handlers as stale-write actions', async () => {
    const root = fixture({
      'src/page.svelte.ts': `let text = $state('hi');
export const edit = () => { text = text + '!'; };
export const load = async () => {
  const res = await fetch('/expand');
  text = await res.text();
};`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'stale-write');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('edit');
    expect(source).toContain('load');
  });

  it('keeps an async then continuation when the lifecycle function has no await', async () => {
    const root = fixture({
      'src/Search.svelte': `<script>
  let hits = \$state([]);
  \$effect(async () => {
    fetch('/search').then((data) => {
      hits = data;
    });
  });
</script>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('hits = data');
  });

  it('does not treat a non-store set call as a cell write', async () => {
    const root = fixture({
      'src/Search.svelte': `<script>
  let hits = \$state([]);
  \$effect(() => {
    const params = new URLSearchParams();
    fetch('/search').then(() => {
      params.set('q', 'x');
      hits = [];
    });
  });
</script>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source.includes('params = "x"')).toBe(false);
    expect(source.includes('params.set')).toBe(false);
  });

  it('does not let a file-wide last-write-wins comment hide another writer', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  let title = \$state('t');
  const onTextChange = (next) => { text = next; };
  const onTitleChange = (next) => { title = next; };
  const saveText = async () => {
    const res = await fetch('/text');
    // svelte-tla-ignore: last-write-wins
    text = await res.text();
  };
  const pad = 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
  const saveTitle = async () => {
    const res = await fetch('/title');
    title = await res.text();
  };
</script>
<button onclick={() => saveTitle()}>go</button>
<button onclick={() => onTitleChange(title + '!')}>edit</button>
<p>{pad}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write').length).toBeGreaterThan(0);
  });

  it('does not model async onMount cleanup as running', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  import { onMount } from 'svelte';
  let keep = true;
  onMount(async () => {
    await fetch('/x');
    if (!keep) return;
    document.title = 'late';
    return () => { keep = false; };
  });
</script>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const cleanup = source.slice(source.indexOf('onMountCleanup'), source.indexOf('onMountThen'));
    expect(cleanup.includes('keep = false')).toBe(false);
  });

  it('declares continuation token so a generation-guarded load model can run', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
let gen = 0;
export async function load({ fetch }) {
  const token = ++gen;
  const res = await fetch('/data');
  const data = await res.json();
  if (token !== gen) return cache;
  cache = data;
  return cache;
}
`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'stale-nav');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('let token');
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'kit-stale-load');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.message !== 'tla-ts check failed: noStaleNavApply')).toBe(true);
    expect(hits.every((finding) => !(finding.evidence ?? '').includes('token is not defined'))).toBe(true);
    expect(hits.every((finding) => finding.verdict === 'VERIFIED_AT_BOUNDS')).toBe(true);
  });

  it('does not treat an edit before a generation-guarded start as a stale overwrite', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  let expandGen = 0;
  const onTextChange = (next) => {
    text = next;
    expandGen += 1;
  };
  const onWordClick = async () => {
    const token = ++expandGen;
    const res = await fetch('/expand');
    const data = await res.json();
    if (token !== expandGen) return;
    text = data.t ?? 'expand';
  };
</script>
<button onclick={() => onWordClick()}>expand</button>
<button onclick={() => onTextChange(text + '!')}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(
      hits.every((finding) => {
        const trace = (finding.trace ?? []).map((step) => step.action).filter(Boolean).join(' -> ');
        return trace !== 'onTextChange -> onWordClick -> onWordClickResolve';
      })
    ).toBe(true);
    expect(hits.every((finding) => finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
  });

  it('confirms a bind:value edit clobbered by an unguarded async write', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    text = data.t ?? 'expand';
  };
</script>
<input bind:value={text} />
<button onclick={() => onWordClick()}>expand</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'stale-async-write');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.trace?.some((step) => step.action === 'bind_text')).toBe(true);
    expect(hits[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('prints abort so a signal.aborted guard can hold', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const controller = new AbortController();
    fetch('/x', { signal: controller.signal }).then(() => {
      if (controller.signal.aborted) return;
      node.textContent = 'late';
    });
    return () => { controller.abort(); };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('aborted = true');
    expect(source).toContain('if (aborted)');
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
  });

  it('does not confirm a complete form apply from a static sibling that matches a partial view', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
  };
</script>
<button onclick={() => save()}>save</button>
<p>10</p>
<p>{first}{second}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Form.svelte',
        line: 4,
        hazard: 'form-half-apply',
        contract: 'noHalfAppliedForm',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async form writes first, second without failure compensation (noHalfAppliedForm)',
        engine: 'tla-ts',
        trace: [
          { action: 'save', state: {} },
          { action: 'saveResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('confirms the half-apply writer named by the finding line', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let a = \$state(0);
  let b = \$state(0);
  let c = \$state(0);
  let d = \$state(0);
  const saveOk = async () => {
    await fetch('/ok');
    a = 1;
    b = 1;
  };
  const saveHalf = async () => {
    await fetch('/half');
    c = 1;
    return;
    d = 1;
  };
</script>
<button onclick={() => saveOk()}>ok</button>
<button onclick={() => saveHalf()}>half</button>
<p>{a}{b}</p>
<p>{c}{d}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'form-half-apply');
    const half = hits.find((finding) => finding.line === 11);
    expect(half?.verdict).toBe('CONFIRMED_BUG');
    expect(hits.every((finding) => finding.line === 11 || finding.verdict !== 'CONFIRMED_BUG')).toBe(true);
  });

  it('does not rule out an attach continuation that writes $state after unmount', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let hits = \$state(0);
  function paint(node) {
    fetch('/x').then(() => {
      hits = 1;
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>
<p>idle</p>`
    });
    const { findings } = await verifyRepo(root);
    const attach = ofHazard(findings, 'attach-async-no-cancel');
    expect(attach.length).toBeGreaterThan(0);
    expect(attach.every((finding) => finding.verdict !== 'FALSE_POSITIVE_RULED_OUT')).toBe(true);
  });

  it('keeps a throwing load confirmation from leaving an unhandled rejection', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
export async function load({ fetch }) {
  throw new Error('boom');
  cache = 1;
  return cache;
}
`
    });
    const files = discoverRepo(root);
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on('unhandledRejection', onUnhandled);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/routes/+page.ts',
        line: 2,
        hazard: 'kit-stale-load',
        contract: 'noStaleNavApply',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'load can apply after a newer navigation (noStaleNavApply)',
        engine: 'tla-ts',
        trace: [
          { action: 'load', state: {} },
          { action: 'navigate', state: {} },
          { action: 'loadResolve', state: {} }
        ]
      }
    ]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off('unhandledRejection', onUnhandled);
    expect(confirmed[0]?.verdict).toBe('NEEDS_RUNTIME_CHECK');
    expect(unhandled).toBe(0);
  });

  it('emits a default form action under a legal export name', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  export const actions = {
    default: async () => {
      await fetch('/save');
      first = 1;
      return;
      second = 1;
    }
  };
</script>
<button onclick={() => actions.default()}>save</button>
<p>{first}{second}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'form-half-apply');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('export const defaultAction');
    expect(source.includes('export const default =')).toBe(false);
    const { findings } = await verifyRepo(root);
    const hits = ofHazard(findings, 'form-half-apply');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.message !== 'tla-ts check failed: noHalfAppliedForm')).toBe(true);
  });

  it('models a store bind as an editor for a stale async write', async () => {
    const root = fixture({
      'src/text.svelte.ts': `import { writable } from 'svelte/store';
export const text = writable('hi');
`,
      'src/Page.svelte': `<script>
  import { text } from './text.svelte.ts';
  const load = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    text.set(data.t ?? 'late');
  };
</script>
<input bind:value={\$text} />
<button onclick={() => load()}>go</button>
<p>{\$text}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'stale-write');
    expect(slice).toBeDefined();
    expect(slice?.kind === 'stale-write' && slice.editors.some((editor) => editor.name.startsWith('bind_'))).toBe(true);
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write').length).toBeGreaterThan(0);
  });

  it('keeps a parent callback write after the child continuation returns', async () => {
    const root = fixture({
      'src/Child.svelte': `<script>
  let { onDone } = \$props();
  const go = async () => {
    const res = await fetch('/done');
    const data = await res.text();
    onDone?.(data);
    return;
  };
</script>
<button onclick={() => go()}>go</button>`,
      'src/Parent.svelte': `<script>
  import Child from './Child.svelte';
  let text = \$state('hi');
</script>
<Child onDone={(next) => { text = next }} />
<button onclick={() => { text = text + '!'; }}>edit</button>
<p>{text}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find(
      (item) => item.kind === 'stale-write' && item.file === 'src/Parent.svelte'
    );
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const apply = source.slice(source.indexOf('const apply = () => {'), source.indexOf('apply();'));
    expect(apply.includes('return;')).toBe(false);
    expect(apply).toContain('text = next');
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write').length).toBeGreaterThan(0);
  });

  it('clears the abort flag when a later request starts', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    let controller = new AbortController();
    fetch('/x', { signal: controller.signal }).then(() => {
      if (controller.signal.aborted) return;
      node.textContent = 'late';
    });
    return () => { controller.abort(); };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const start = source.slice(source.indexOf('export const paint ='), source.indexOf('export const paintCleanup'));
    expect(start).toContain('aborted = false');
  });

  it('does not confirm a stale write from an unbound first field', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  let decoy = \$state('pad');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    text = data.t ?? 'expand';
    decoy = 'pad';
  };
</script>
<input value={decoy} />
<button onclick={() => onWordClick()}>expand</button>
<p>{text}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Expand.svelte',
        line: 4,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Expand.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('keeps overlapping load locals on separate request slots', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
let gen = 0;
export async function load({ fetch }) {
  const token = ++gen;
  const res = await fetch('/data');
  const data = await res.json();
  if (token !== gen) return cache;
  cache = data;
  return cache;
}
`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'stale-nav');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('let token_0');
    expect(source).toContain('let token_1');
    expect(source).toContain('export const loadResolve_1');
    expect(source).toContain('export const navigate = () => {');
    const navigate = source.slice(source.indexOf('export const navigate ='), source.indexOf('export const loadResolve'));
    expect(navigate).toContain('nav = nav + 1');
    const load = source.slice(source.indexOf('export const load ='), source.indexOf('export const navigate ='));
    expect(load).toContain('token_0 = token');
  });

  it('does not keep an earlier edit flag on a newer start', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = \$state('hi');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    text = data.t ?? 'expand';
  };
  const onTextChange = (next) => { text = next; };
</script>
<button onclick={() => onWordClick()}>expand</button>
<button onclick={() => onTextChange(text + '!')}>edit</button>
<p>{text}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'stale-write');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('edited_0 = false');
    expect(source).toContain('edited_1 = false');
    expect(source.includes('if (inflight === 0) edited = false')).toBe(false);
  });

  it('resets the synthetic abort flag when a source cell ends with aborted', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let isAborted = \$state(false);
  function paint(node) {
    const controller = new AbortController();
    fetch('/x', { signal: controller.signal }).then(() => {
      if (controller.signal.aborted) return;
      node.textContent = 'late';
    });
    return () => { controller.abort(); };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const start = source.slice(source.indexOf('export const paint ='), source.indexOf('export const paintCleanup'));
    expect(start).toContain('aborted = false');
    expect(start.includes('isAborted = false')).toBe(false);
  });

  it('resets the synthetic abort observer when the source cell is named aborted', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let aborted = \$state(false);
  function paint(node) {
    const controller = new AbortController();
    fetch('/x', { signal: controller.signal }).then(() => {
      if (controller.signal.aborted) return;
      node.textContent = 'late';
    });
    return () => { controller.abort(); };
  }
</script>
<div {@attach paint}></div>
<p>{aborted}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    const start = source.slice(source.indexOf('export const paint ='), source.indexOf('export const paintCleanup'));
    expect(start.split('\n')).toContain('  obs_aborted = false;');
    expect(start.split('\n')).not.toContain('  aborted = false;');
  });

  it('does not click a longer form action when matching a shorter name', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let a = \$state(0);
  let b = \$state(0);
  let c = \$state(0);
  let d = \$state(0);
  const save = async () => {
    await fetch('/save');
    a = 1;
    b = 1;
  };
  const saveAll = async () => {
    await fetch('/all');
    c = 1;
    return;
    d = 1;
  };
</script>
<button onclick={() => saveAll()}>all</button>
<button onclick={() => save()}>save</button>
<p>{a}{b}</p>
<p>{c}{d}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Form.svelte',
        line: 5,
        hazard: 'form-half-apply',
        contract: 'noHalfAppliedForm',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async form writes a, b without failure compensation (noHalfAppliedForm)',
        engine: 'tla-ts',
        trace: [
          { action: 'save', state: {} },
          { action: 'saveResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('does not rule out an attach $state write because another function writes node text', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let hits = \$state(0);
  function paint(node) {
    fetch('/x').then(() => {
      hits = 1;
    });
    return () => {};
  }
  function label(node) {
    node.textContent = 'ready';
  }
</script>
<div {@attach paint}></div>
<div {@attach label}></div>`
    });
    const { findings } = await verifyRepo(root);
    const attach = ofHazard(findings, 'attach-async-no-cancel');
    expect(attach.length).toBeGreaterThan(0);
    expect(attach.every((finding) => finding.verdict !== 'FALSE_POSITIVE_RULED_OUT')).toBe(true);
  });

  it('does not hang load confirmation when load waits on a timer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cache;
export async function load({ fetch }) {
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const res = await fetch('/data');
  cache = await res.json();
  return cache;
}
`
    });
    const files = discoverRepo(root);
    const started = Date.now();
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/routes/+page.ts',
        line: 2,
        hazard: 'kit-stale-load',
        contract: 'noStaleNavApply',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'load can apply after a newer navigation (noStaleNavApply)',
        engine: 'tla-ts',
        trace: [
          { action: 'load', state: {} },
          { action: 'navigate', state: {} },
          { action: 'loadResolve', state: {} }
        ]
      }
    ]);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(confirmed[0]?.verdict).toBe('NEEDS_RUNTIME_CHECK');
  });

  it('keeps overlapping form locals on separate submit slots', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let a = \$state(0);
  let b = \$state(0);
  const save = async () => {
    const next = 1;
    await fetch('/save');
    a = next;
    return;
    b = next;
  };
</script>
<button onclick={() => save()}>save</button>
<p>{a}{b}</p>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'form-half-apply');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('let next_0');
    expect(source).toContain('let next_1');
    expect(source).toContain('export const saveResolve_1');
  });

  it('does not let AST detectors decide the four translated hazards', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    let cancelled = false;
    fetch('/x').then(() => {
      node.textContent = 'late';
    });
    return () => { cancelled = true; };
  }
</script>
<div {@attach paint}></div>`
    });
    const files = discoverRepo(root);
    const modeled = new Set(['attach-async-no-cancel', 'onmount-async-no-cancel', 'effect-async-no-cancel', 'stale-async-write', 'kit-stale-load', 'form-half-apply']);
    expect(detectHazards(files).some((finding) => modeled.has(finding.hazard))).toBe(false);
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'attach-async-no-cancel');
    expect(hits[0]?.engine).toBe('tla-ts');
    expect(hits[0]?.trace?.length).toBeGreaterThan(0);
  });

  it('prints host calls and typeof so a lifecycle model can run', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let cleanup;
    fetch('/x').then(() => {
      if (typeof cleanup === 'function') cleanup();
      if (!reduced) node.textContent = 'late';
    });
    return () => { cleanup = undefined; };
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    const source = emitTlaTs(slice!);
    expect(source).toContain('typeof cleanup');
    expect(source.includes('window')).toBe(false);
    const result = await runTlaTs(source);
    expect(result.status).not.toBe('error');
  });

  it('keeps a some() guard and an imported flag from verifying a late write away', async () => {
    const someRoot = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const flags = [];
    fetch('/x').then(() => {
      if (flags.some((flag) => flag)) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const someSlice = slicesOf(extractAppModel(discoverRepo(someRoot))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(someSlice!)).toContain('flags.some');
    const someReport = await verifyRepo(someRoot);
    expect(reported(someReport.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const flagRoot = fixture({
      'src/flags.ts': 'export const FLAG = true;',
      'src/Card.svelte': `<script>
  import { FLAG } from './flags.ts';
  function paint(node) {
    fetch('/x').then(() => {
      if (FLAG) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const flagSlice = slicesOf(extractAppModel(discoverRepo(flagRoot))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(flagSlice!)).toContain('if (true)');
    const flagReport = await verifyRepo(flagRoot);
    expect(reported(flagReport.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a late write that sits inside while (false)', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    setTimeout(() => {
      while (false) {
        node.textContent = 'late';
      }
    }, 0);
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(slice).toBeDefined();
    expect(emitTlaTs(slice!)).not.toContain('textContent = "late"');
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(false);
  });

  it('keeps a map() length guard from verifying a late write away', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const flags = [true];
    fetch('/x').then(() => {
      if (flags.map((flag) => flag).length) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(slice!)).toContain('flags.map');
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('keeps a response.status guard from verifying a late write away', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then((response) => {
      if (response.status !== 200) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(slice!)).toContain('host_response_status !== 200');
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a late write guarded by while (ready) when ready stays false', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    let ready = false;
    fetch('/x').then(() => {
      while (ready) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const slice = slicesOf(extractAppModel(discoverRepo(root))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(slice!)).toContain('if (ready)');
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(false);
  });

  it('models a successful fetch so a stale overwrite is not verified away', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let text = $state('old');
  const load = async () => {
    const response = await fetch('/x');
    if (!response.ok) return;
    text = 'fresh';
  };
  const edit = () => { text = 'edited'; };
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a late write that happens inside forEach', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      [1].forEach(() => { node.textContent = 'late'; });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('keeps a user method named remove from verifying a late write away', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const bag = { remove() { return true; } };
    fetch('/x').then(() => {
      if (!bag.remove()) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('keeps a state cell named window from verifying a late write away', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let window = $state(1);
  function paint(node) {
    fetch('/x').then(() => {
      if (!window) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a late write that reads a for-of item', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const items = [{ skip: false }];
    fetch('/x').then(() => {
      for (const item of items) {
        if (item.skip) continue;
        node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not treat an empty continuation as a late write', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => { console.log('done'); });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(false);
  });

  it('confirms a late write that an async helper performs after await', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const run = async () => {
      await fetch('/x');
      node.textContent = 'late';
    };
    run();
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a late write guarded by an imported store', async () => {
    const root = fixture({
      'src/flag.ts': `import { writable } from 'svelte/store';
export const FLAG = writable(true);`,
      'src/Card.svelte': `<script>
  import { FLAG } from './flag.ts';
  function paint(node) {
    fetch('/x').then(() => {
      if (!$FLAG) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('keeps a user querySelector guard and a then local named document', async () => {
    const queryRoot = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const bag = { querySelector() { return true; } };
    fetch('/x').then(() => {
      if (!bag.querySelector()) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const queryReport = await verifyRepo(queryRoot);
    expect(reported(queryReport.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const documentRoot = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      const document = 1;
      if (!document) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const documentReport = await verifyRepo(documentRoot);
    expect(reported(documentReport.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a late write from the second for-of item and from reduce', async () => {
    const loopRoot = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const items = [{ skip: true }, { skip: false }];
    fetch('/x').then(() => {
      for (const item of items) {
        if (item.skip) continue;
        node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const loopReport = await verifyRepo(loopRoot);
    expect(reported(loopReport.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const reduceRoot = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      [1].reduce(() => { node.textContent = 'late'; }, 0);
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const reduceReport = await verifyRepo(reduceRoot);
    expect(reported(reduceReport.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a write that a return inside the loop skips', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const items = [1];
    fetch('/x').then(() => {
      for (const item of items) {
        return;
      }
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(findings.some((finding) => finding.verdict === 'CONFIRMED_BUG')).toBe(false);
  });

  it(
    'confirms late writes the printer used to drop or fold',
    async () => {
    const cases = [
      `<script>
  function paint(node) {
    const bag = { items: [1] };
    fetch('/x').then(() => {
      bag.items.forEach(() => { node.textContent = 'late'; });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    const items = [1];
    fetch('/x').then(() => {
      items.filter(() => true).forEach(() => { node.textContent = 'late'; });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function remove() { return true; }
  function paint(node) {
    fetch('/x').then(() => {
      if (!remove()) return;
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    const items = [1];
    fetch('/x').then(() => {
      for (const window of items) {
        if (!window) continue;
        node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    const rows = [[1]];
    fetch('/x').then(() => {
      rows.forEach((row) => { row.forEach(() => { node.textContent = 'late'; }); });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    const items = [{ skip: false }];
    fetch('/x').then(() => {
      for (const { skip } of items) {
        if (skip) continue;
        node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    const run = async () => {
      node.dataset.started = '1';
      await fetch('/x');
      node.textContent = 'late';
    };
    run();
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    ];
    for (const source of cases) {
      const root = fixture({ 'src/Card.svelte': source });
      const { findings } = await verifyRepo(root);
      expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
    }
  },
    60_000
  );

  it('declares an imported module let so a load model can run', async () => {
    const root = fixture({
      'src/flag.ts': `export let applied = 0;\n`,
      'src/routes/+page.server.ts': `import { applied } from '../flag.ts';
let cache = 0;
export async function load({ fetch }) {
  const data = await fetch('/x');
  if (!applied) cache = 1;
  return { cache, data };
}
`
    });
    const { findings } = await verifyRepo(root);
    const hit = reported(findings, 'kit-stale-load')[0];
    expect(hit?.evidence).not.toContain('applied is not defined');
    expect(hit?.trace?.length ?? 0).toBeGreaterThan(0);
  });

  it(
    'confirms late writes the printer used to fold or skip',
    async () => {
    const cases = [
      `<script>
  function paint(node) {
    fetch('/x').then(() => {
      if (!document.hidden) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    const flags = [true];
    fetch('/x').then(() => {
      if ([...flags].includes(true)) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    fetch('/x').then(async (response) => {
      const text = await response.text();
      if (text.length) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    fetch('/x').then(() => {
      [1].forEach(() => {
        switch (1) { case 1: break; }
      });
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  let ready = $state(true);
  function note() {
    if (ready) return;
    ready = false;
  }
  function paint(node) {
    note();
    fetch('/x').then(() => { node.textContent = 'late'; });
    return () => {};
  }
</script>
<div {@attach paint}></div>`,
      `<script>
  function paint(node) {
    function arm(flag) { if (flag) node.dataset.armed = '1'; }
    arm(true);
    fetch('/x').then(() => { node.textContent = 'late'; });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    ];
    for (const source of cases) {
      const root = fixture({ 'src/Card.svelte': source });
      const { findings } = await verifyRepo(root);
      expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
    }
  },
    60_000
  );

  it('keeps a default export and a member fetch guard in the late-write model', async () => {
    const exported = fixture({
      'src/flags.ts': `const FLAG = true;\nexport default FLAG;\n`,
      'src/Card.svelte': `<script>
  import FLAG from './flags';
  function paint(node) {
    fetch('/x').then(() => {
      if (FLAG) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const exportedFindings = await verifyRepo(exported);
    expect(reported(exportedFindings.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const moduleFlag = fixture({
      'src/Card.svelte': `<script module>
  const FLAG = true;
  export { FLAG };
</script>
<script>
  function paint(node) {
    fetch('/x').then(() => {
      if (FLAG) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const moduleFindings = await verifyRepo(moduleFlag);
    expect(reported(moduleFindings.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const fetched = fixture({
      'src/Card.svelte': `<script>
  const api = { fetch };
  function paint(node) {
    const run = async () => {
      const response = await api.fetch('/x');
      if (response.ok) node.textContent = 'late';
    };
    run();
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const fetchedFindings = await verifyRepo(fetched);
    expect(reported(fetchedFindings.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('keeps a for-of continue from skipping the write after the loop', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const items = [{ skip: true }];
    fetch('/x').then(() => {
      for (const item of items) {
        if (item.skip) continue;
      }
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a late write inside getTracks forEach', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      stream.getTracks().forEach(() => { node.textContent = 'late'; });
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a loop break or a rejected filter write', async () => {
    const broken = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const items = [0, 1];
    fetch('/x').then(() => {
      for (const item of items) {
        if (!item) break;
        node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const brokenFindings = await verifyRepo(broken);
    expect(ofHazard(brokenFindings.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('VERIFIED_AT_BOUNDS');

    const filtered = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const rows = [[1]];
    fetch('/x').then(() => {
      for (const row of rows) {
        if (row.filter((item) => { return item < 0; }).length) node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const filteredFindings = await verifyRepo(filtered);
    expect(ofHazard(filteredFindings.findings, 'attach-async-no-cancel')[0]?.verdict).toBe('VERIFIED_AT_BOUNDS');
  });

  it('confirms written guards and field writes the model used to drop', async () => {
    const ready = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      if (document.readyState === 'complete') node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(ready)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const query = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      if (document.querySelector('div')) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(query)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const finished = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').finally(() => { node.textContent = 'late'; });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(finished)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const micro = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    queueMicrotask(() => { node.textContent = 'late'; });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(micro)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const field = fixture({
      'src/App.svelte': `<script>
  let box = $state({ text: 'hi' });
  const edit = () => { box.text = 'edited'; };
  const load = async () => {
    const res = await fetch('/x');
    box.text = await res.text();
  };
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{box.text}</p>`
    });
    expect(reported((await verifyRepo(field)).findings, 'stale-async-write')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a stale overwrite when a helper and an editor share a name', async () => {
    const root = fixture({
      'src/Card.svelte': `<script>
  let text = $state('');
  function apply(next) { text = next; }
  const load = async () => {
    const next = await fetch('/x').then((r) => r.text());
    apply(next);
  };
  const edit = () => { apply('edited'); };
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{text}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'stale-async-write')[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('lets tla-ts find late writes the continuation walk used to drop', async () => {
    const chained = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {}).then(() => {
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(chained)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const hiddenTimer = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    setTimeout(() => {
      node.textContent = 'late';
    }, 5);
    fetch('/x').then(() => {});
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(hiddenTimer)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const asyncAttach = fixture({
      'src/Card.svelte': `<script>
  const paint = async (node) => {
    let cancelled = false;
    await fetch('/x');
    if (!cancelled) node.textContent = 'late';
    return () => { cancelled = true; };
  };
</script>
<div {@attach paint}></div>`
    });
    const attachSlice = slicesOf(extractAppModel(discoverRepo(asyncAttach))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(attachSlice!)).not.toContain('cancelled = true');
    expect(emitTlaTs(attachSlice!)).not.toContain('cancelledOn');
    expect(reported((await verifyRepo(asyncAttach)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const asyncEffect = fixture({
      'src/Card.svelte': `<script>
  let hits = $state(0);
  $effect(async () => {
    let cancelled = false;
    await fetch('/x');
    if (!cancelled) {
      hits = 1;
      document.body.dataset.late = '1';
    }
    return () => { cancelled = true; };
  });
</script>
<p>{hits}</p>`
    });
    expect(reported((await verifyRepo(asyncEffect)).findings, 'effect-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const half = fixture({
      'src/Form.svelte': `<script>
  let first = $state('a');
  let second = $state('b');
  const save = async () => {
    await fetch('/save');
    first = 'A';
    throw new Error('fail');
    second = 'B';
  };
</script>
<button onclick={() => { void save().catch(() => {}); }}>save</button>
<p>{first}{second}</p>`
    });
    expect(reported((await verifyRepo(half)).findings, 'form-half-apply')[0]?.verdict).toBe('CONFIRMED_BUG');

    const xhr = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/x');
    xhr.onload = () => { node.textContent = 'late'; };
    xhr.send();
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(xhr)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const timed = fixture({
      'src/Card.svelte': `<script>
  let text = $state('hi');
  const load = async () => {
    const next = await new Promise((resolve) => {
      setTimeout(() => resolve('fromFetch'), 40);
    });
    text = next;
  };
  const edit = () => { text = 'edited'; };
</script>
<button onclick={load}>load</button>
<button onclick={edit}>edit</button>
<p>{text}</p>`
    });
    expect(reported((await verifyRepo(timed)).findings, 'stale-async-write')[0]?.verdict).toBe('CONFIRMED_BUG');

    const hostAssign = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    const pending = new Promise((resolve) => {
      globalThis.__release = () => resolve('late');
    });
    pending.then((text) => {
      node.textContent = text;
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const hostSlice = slicesOf(extractAppModel(discoverRepo(hostAssign))).find((item) => item.kind === 'lifecycle-async');
    expect(emitTlaTs(hostSlice!)).not.toContain('0.__release');
    const hostCheck = await runTlaTs(emitTlaTs(hostSlice!));
    expect(hostCheck.status).not.toBe('error');

    const emptyCatch = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      node.textContent = 'late';
    }).catch(() => {});
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(emptyCatch)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const listed = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      const nodes = document.querySelectorAll('div');
      if (nodes.length) node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(listed)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const unequal = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      if (document.title !== 'never') node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(unequal)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const laterThen = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => { return; }).then(() => { node.textContent = 'late'; });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(laterThen)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const switchLoop = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      for (const item of [1, 2]) {
        switch (item) { case 1: break; }
        node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    expect(reported((await verifyRepo(switchLoop)).findings, 'attach-async-no-cancel')[0]?.verdict).toBe('CONFIRMED_BUG');

    const matchedDefault = fixture({
      'src/Card.svelte': `<script>
  function paint(node) {
    fetch('/x').then(() => {
      switch (1) {
        case 1: break;
        default: node.textContent = 'late';
      }
    });
    return () => {};
  }
</script>
<div {@attach paint}></div>`
    });
    const defaultSlice = slicesOf(extractAppModel(discoverRepo(matchedDefault))).find((item) => item.kind === 'lifecycle-async');
    expect((await runTlaTs(emitTlaTs(defaultSlice!))).status).toBe('ok');

    const gated = fixture({
      'src/Edit.svelte': `<script>
  let { text, onTextChange, onEditingChange, onWordClick } = $props();
  let isEditing = $state(false);
  function handleClick() {
    if (!isEditing) {
      onEditingChange(true);
      isEditing = true;
      return;
    }
    isEditing = false;
    onEditingChange(false);
    onTextChange(text);
  }
</script>
<button onclick={handleClick}>{isEditing ? 'Done' : 'Edit'}</button>
<button onclick={() => onWordClick()}>go</button>
<p>{text}</p>`,
      'src/Page.svelte': `<script>
  import Edit from './Edit.svelte';
  let text = $state('hi');
  let editing = false;
  let expandGen = 0;
  const onTextChange = (next) => { text = next; };
  const onEditingChange = (next) => {
    editing = next;
    if (!next) return;
    expandGen += 1;
  };
  const onWordClick = async () => {
    if (editing) return;
    const token = ++expandGen;
    const snap = text;
    const res = await fetch('/expand');
    if (token !== expandGen || editing) return;
    const data = await res.json();
    if (token !== expandGen || editing) return;
    text = data.t ?? snap;
  };
</script>
<Edit {text} {onTextChange} {onEditingChange} {onWordClick} />`
    });
    const gatedSlice = slicesOf(extractAppModel(discoverRepo(gated))).find(
      (item) => item.kind === 'stale-write' && item.cellName === 'text' && item.start.name === 'onWordClick'
    );
    const gatedModel = emitTlaTs(gatedSlice!);
    expect(gatedModel).toContain('editing');
    expect(gatedModel).toContain('onEditingChange(true)');
    expect((await runTlaTs(gatedModel)).status).toBe('ok');
    expect(reported((await verifyRepo(gated)).findings, 'stale-async-write')).toHaveLength(0);
  }, 30000);

  it('resolves default intercept fetch as an array for list stores', async () => {
    const root = fixture({
      'src/Folders.svelte': `<script>
  import { writable } from 'svelte/store';
  const folders = writable([]);
  $effect(() => {
    let live = true;
    fetch('/api/v1/folders').then((res) => res.json()).then((data) => {
      if (!live) return;
      if (!Array.isArray(data)) throw new Error('fetch body was not an array');
      folders.set(data);
    });
    return () => {
      live = false;
    };
  });
</script>
<p>{$folders.map((folder) => folder.name ?? '').join(',')}</p>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Folders.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 4,
      hazard: 'effect-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'effect'
    });
    expect(result.evidence ?? '').not.toMatch(/map is not a function/);
    expect(result.evidence ?? '').not.toMatch(/could not mount/);
  });

  it('resolves default intercept fetch with nested content for object-field continuations', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  function paint(node) {
    fetch('/expand').then((res) => res.json()).then((data) => {
      node.textContent = data.content[0].text;
    });
  }
</script>
<div {@attach paint}></div>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('Expand.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 8,
      hazard: 'attach-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'attach'
    });
    expect(result.evidence ?? '').not.toMatch(/could not mount/);
    expect(result.evidence ?? '').not.toMatch(/Cannot read propert/);
    expect(result.verdict).toBe('CONFIRMED_BUG');
    expect(result.evidence ?? '').toMatch(/lateWrite=true/);
  });

  it('fulfills default intercept fetch with a real Response that supports arrayBuffer', async () => {
    const root = fixture({
      'src/FetchShape.svelte': `<script>
  function paint(node) {
    fetch('/shape').then(async (res) => {
      if (!(res instanceof Response)) throw new Error('fetch result was not a Response');
      const buf = await res.clone().arrayBuffer();
      if (!(buf instanceof ArrayBuffer)) throw new Error('arrayBuffer failed');
      const cloned = await res.clone().json();
      if (cloned.content?.[0]?.text !== 'fromFetch') throw new Error('clone lost content');
      const data = await res.json();
      node.textContent = data.content[0].text;
    });
  }
</script>
<div {@attach paint}></div>`
    });
    const files = discoverRepo(root);
    const file = files.find((item) => item.file.endsWith('FetchShape.svelte'));
    expect(file).toBeDefined();
    const result = await confirmEffectAsync(root, file, {
      file: file!.file,
      line: 12,
      hazard: 'attach-async-no-cancel',
      contract: 'noLateAfterDestroy',
      verdict: 'NEEDS_RUNTIME_CHECK',
      message: 'attach'
    });
    expect(result.evidence ?? '').not.toMatch(/could not mount/);
    expect(result.evidence ?? '').not.toMatch(/was not a Response/);
    expect(result.evidence ?? '').not.toMatch(/arrayBuffer failed/);
    expect(result.evidence ?? '').not.toMatch(/Cannot read propert/);
    expect(result.verdict).toBe('CONFIRMED_BUG');
    expect(result.evidence ?? '').toMatch(/lateWrite=true/);
  });

  it('confirms a telescopic fromFetch overwrite when expand guards are removed', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = $state('hi');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  const edit = () => {
    text = 'edited';
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => edit()}>edit</button>
<p>{text}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Expand.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Expand.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('does not confirm a stale write when Save changes the view without an edit', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = $state('hi');
  let saved = $state(false);
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  const startEdit = () => {};
  const save = () => {
    saved = true;
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => startEdit()}>edit</button>
<button onclick={() => save()}>Save</button>
{#if saved}<p>saved</p>{/if}
<p>{text}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Expand.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Expand.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('does not treat a prefilled unrelated input or Save as a landed stale-cell edit', async () => {
    const root = fixture({
      'src/Expand.svelte': `<script>
  let text = $state('hi');
  let note = $state('');
  let saved = $state(false);
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  const startEdit = () => {};
  const save = () => {
    saved = true;
  };
</script>
{#if !saved}
  <input bind:value={note} />
{/if}
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => startEdit()}>edit</button>
<button onclick={() => save()}>Save</button>
{#if saved}<p>saved</p>{/if}
<p>{text}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Expand.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Expand.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').not.toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('does not treat a stub onTextChange replay as a landed stale-cell edit', async () => {
    const root = fixture({
      'src/Edit.svelte': `<script>
  let { label = 'note' } = $props();
  let text = $state('hi');
  let saved = $state(false);
  const onTextChange = (next) => {
    text = next;
  };
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  const startEdit = () => {};
  const save = () => {
    saved = true;
  };
</script>
<p>{label}</p>
<button onclick={() => onWordClick()}>go</button>
<button onclick={() => startEdit()}>edit</button>
<button onclick={() => onTextChange(text + '!')}>change</button>
<button onclick={() => save()}>Save</button>
{#if saved}<p>saved</p>{/if}
<p>{text}</p>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Edit.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Edit.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').not.toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a child textarea overwrite when bound edit misses the parent file', async () => {
    const root = fixture({
      'src/Editor.svelte': `<script>
  let { editor } = $props();
  let draft = $state('');
  function handleClick() {
    if (!editor.editing) {
      draft = editor.text;
      editor.setEditing(true);
      return;
    }
    editor.setText(draft);
    editor.setEditing(false);
  }
</script>
<button onclick={handleClick}>{editor.editing ? 'Done' : 'Edit'}</button>
{#if editor.editing}
  <textarea bind:value={draft}></textarea>
{:else}
  <p>{editor.text}</p>
{/if}`,
      'src/Page.svelte': `<script>
  import Editor from './Editor.svelte';
  let text = $state('hi');
  let editing = $state(false);
  const editor = {
    get text() { return text; },
    get editing() { return editing; },
    setEditing(next) { editing = next; },
    setText(next) { text = next; }
  };
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<button onclick={() => onWordClick()}>go</button>
<Editor {editor} />`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a child draft textarea overwrite when a hidden or extra input desyncs field order', async () => {
    const root = fixture({
      'src/Editor.svelte': `<script>
  let { editor } = $props();
  let draft = $state('');
  function handleClick() {
    if (!editor.editing) {
      draft = editor.text;
      editor.setEditing(true);
      return;
    }
    editor.setText(draft);
    editor.setEditing(false);
  }
</script>
<button onclick={handleClick}>{editor.editing ? 'Done' : 'Edit'}</button>
{#if editor.editing}
  <textarea bind:value={draft}></textarea>
{:else}
  <p>{editor.text}</p>
{/if}`,
      'src/Page.svelte': `<script>
  import Editor from './Editor.svelte';
  let text = $state('hi');
  let editing = $state(false);
  let csrf = $state('token');
  let note = $state('');
  const editor = {
    get text() { return text; },
    get editing() { return editing; },
    setEditing(next) { editing = next; },
    setText(next) { text = next; }
  };
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<input type="hidden" bind:value={csrf} />
<Editor {editor} />
<input bind:value={note} />
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a child draft input overwrite when a hidden input and another input share its kind', async () => {
    const root = fixture({
      'src/Editor.svelte': `<script>
  let { editor } = $props();
  let draft = $state('');
  function handleClick() {
    if (!editor.editing) {
      draft = editor.text;
      editor.setEditing(true);
      return;
    }
    editor.setText(draft);
    editor.setEditing(false);
  }
</script>
<button onclick={handleClick}>{editor.editing ? 'Done' : 'Edit'}</button>
{#if editor.editing}
  <input bind:value={draft} />
{:else}
  <p>{editor.text}</p>
{/if}`,
      'src/Page.svelte': `<script>
  import Editor from './Editor.svelte';
  let text = $state('hi');
  let editing = $state(false);
  let csrf = $state('token');
  let note = $state('');
  const editor = {
    get text() { return text; },
    get editing() { return editing; },
    setEditing(next) { editing = next; },
    setText(next) { text = next; }
  };
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<input type="hidden" bind:value={csrf} />
<input bind:value={note} />
<Editor {editor} />
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a child draft input overwrite when an unrendered parent input would lend its bind', async () => {
    const root = fixture({
      'src/Editor.svelte': `<script>
  let { editor } = $props();
  let draft = $state('');
  function handleClick() {
    if (!editor.editing) {
      draft = editor.text;
      editor.setEditing(true);
      return;
    }
    editor.setText(draft);
    editor.setEditing(false);
  }
</script>
<button onclick={handleClick}>{editor.editing ? 'Done' : 'Edit'}</button>
{#if editor.editing}
  <input bind:value={draft} />
{:else}
  <p>{editor.text}</p>
{/if}`,
      'src/Page.svelte': `<script>
  import Editor from './Editor.svelte';
  let text = $state('hi');
  let editing = $state(false);
  let other = $state('keep');
  const editor = {
    get text() { return text; },
    get editing() { return editing; },
    setEditing(next) { editing = next; },
    setText(next) { text = next; }
  };
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
{#if false}
  <input bind:value={other} />
{/if}
<Editor {editor} />
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a child draft input overwrite when an earlier parent input stays visible', async () => {
    const root = fixture({
      'src/Editor.svelte': `<script>
  let { editor } = $props();
</script>
<input value={editor.text} oninput={(event) => editor.setText(event.currentTarget.value)} />
<p>{editor.text}</p>`,
      'src/Page.svelte': `<script>
  import Editor from './Editor.svelte';
  let text = $state('hi');
  let note = $state('');
  const editor = {
    get text() { return text; },
    setText(next) { text = next; }
  };
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<input bind:value={note} />
<Editor {editor} />
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a visible cell editor when Edit also reveals another input', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let extra = $state(false);
  let search = $state('');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<input value={text} oninput={(event) => text = event.currentTarget.value} />
<p>{text}</p>
<button onclick={() => extra = true}>Edit</button>
{#if extra}<input bind:value={search} />{/if}
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('confirms a cell input when an earlier contenteditable is not the cell', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let note = $state('note');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<div contenteditable="true">{note}</div>
<input value={text} oninput={(event) => text = event.currentTarget.value} />
<p>{text}</p>
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });

  it('does not confirm a parent onMount from a child editor timer', async () => {
    const root = fixture({
      'src/Editor.svelte': `<script>
  import { onDestroy } from 'svelte';
  let destroyed = false;
  setTimeout(() => {
    if (destroyed) return;
  }, 0);
  onDestroy(() => {
    destroyed = true;
  });
</script>
<p>editor</p>`,
      'src/Page.svelte': `<script>
  import { onDestroy, onMount } from 'svelte';
  import Editor from './Editor.svelte';
  onMount(() => {});
  onDestroy(() => {});
</script>
<Editor />`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 4,
        hazard: 'onmount-async-no-cancel',
        contract: 'noLateAfterDestroy',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'onmount starts async work that can finish after teardown (noLateAfterDestroy)',
        engine: 'tla-ts',
        trace: [{ action: 'onMount', state: {} }]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').not.toMatch(/callbacksAfterUnmount=[1-9]/);
  });

  it('confirms a contenteditable cell that also renders beside the editor', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<div contenteditable="true" oninput={(event) => text = event.currentTarget.textContent}>{text}</div>
<p>{text}</p>
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('does not confirm a guarded cell from a mirrored field the fetch clears', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let note = $state('');
  let editing = $state(false);
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    note = '';
    if (editing) return;
    text = sentence;
  };
</script>
<input bind:value={note} />
<p>{note}</p>
<input value={text} oninput={(event) => { text = event.currentTarget.value; editing = true; }} />
<p>{text}</p>
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).not.toBe('CONFIRMED_BUG');
  });

  it('confirms a cell edit hidden by an earlier mirrored field', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let note = $state('');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
</script>
<input bind:value={note} />
<p>{note}</p>
<input value={text} oninput={(event) => text = event.currentTarget.value} />
<p>{text}</p>
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a draft preview only after Done commits the cell', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let editing = $state(false);
  let draft = $state('');
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  function start() {
    draft = text;
    editing = true;
  }
  function done() {
    text = draft;
    editing = false;
  }
</script>
<button onclick={start}>Edit</button>
{#if editing}
  <input bind:value={draft} />
  <p>{draft}</p>
  <button onclick={done}>Done</button>
{:else}
  <p>{text}</p>
{/if}
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('reopens Edit when Done closes the cell editor and leaves another field', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let editing = $state(false);
  let draft = $state('');
  let note = $state('');
  let showNote = $state(false);
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  function start() {
    draft = text;
    editing = true;
    showNote = true;
  }
  function done() {
    text = draft;
    editing = false;
  }
</script>
<button onclick={start}>Edit</button>
{#if showNote}<input bind:value={note} />{/if}
{#if editing}
  <input bind:value={draft} />
  <button onclick={done}>Done</button>
{:else}
  <p>{text}</p>
{/if}
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
  });

  it('confirms a draft editor after Done discards a wrong earlier field', async () => {
    const root = fixture({
      'src/Page.svelte': `<script>
  let text = $state('hi');
  let editing = $state(false);
  let draft = $state('');
  let note = $state('');
  let showNote = $state(false);
  const onWordClick = async () => {
    const res = await fetch('/expand');
    const data = await res.json();
    const sentence = data.content?.[0]?.text;
    if (typeof sentence !== 'string') return;
    text = sentence;
  };
  function start() {
    draft = text;
    editing = true;
    showNote = true;
  }
  function done() {
    text = draft;
    editing = false;
    showNote = false;
  }
</script>
<button onclick={start}>Edit</button>
{#if showNote}<input bind:value={note} />{/if}
{#if editing}
  <input bind:value={draft} />
  <button onclick={done}>Done</button>
{:else}
  <p>{text}</p>
{/if}
<button onclick={() => onWordClick()}>go</button>`
    });
    const files = discoverRepo(root);
    const confirmed = await confirmFindings(root, files, [
      {
        file: 'src/Page.svelte',
        line: 3,
        hazard: 'stale-async-write',
        contract: 'noStaleOverwrite',
        verdict: 'NEEDS_RUNTIME_CHECK',
        message: 'async writer can overwrite a concurrent edit of src/Page.svelte#text (noStaleOverwrite)',
        engine: 'tla-ts',
        trace: [
          { action: 'onWordClick', state: {} },
          { action: 'onWordClickResolve', state: {} }
        ]
      }
    ]);
    expect(confirmed[0]?.verdict).toBe('CONFIRMED_BUG');
    expect(confirmed[0]?.evidence ?? '').toMatch(/late async write overwrote an in-flight user edit/);
  });
});
