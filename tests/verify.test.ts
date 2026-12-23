import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { verifyRepo } from '../src/verify/index.ts';
import { discoverRepo } from '../src/verify/discover.ts';
import { confirmFindings } from '../src/verify/runtime.ts';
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

  it('rules out a late async write guarded by generation and editing', async () => {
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
    expect(reported(findings, 'stale-async-write')).toHaveLength(0);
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
    expect(hits[0]?.trace?.some((step) => step.action === 'unknownAsyncStart' || step.action === 'startAsync')).toBe(
      true
    );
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
  });

  it('does not treat a synchronous imported call as lifecycle async work', async () => {
    const root = fixture({
      'src/SyncImport.svelte': `<script>
  import { untrack } from 'svelte';
  let n = \$state(0);
  \$effect(() => {
    untrack(() => n);
  });
</script>
<p>{n}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'effect-async-no-cancel')).toHaveLength(0);
  });

  it('flags async {@attach} reached through a conditional expression', async () => {
    const root = fixture({
      'src/CondAttach.svelte': `<script>
  let on = true;
  function paint(node) {
    fetch('/frame').then(() => {
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach on && paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'attach-async-no-cancel');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.engine).toBe('tla-ts');
  });

  it('does not verify a module-cache load just because depends appears', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;

export async function load({ depends }) {
  depends('app:data');
  if (!cached) cached = { n: 1 };
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load that only reads a module cache', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached = { n: 1 };

export function load() {
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load that writes module-level $state', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached = \$state({ n: 1 });

export async function load() {
  cached = { n: 2 };
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a form whose catch only logs', async () => {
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
      console.error('mid');
      return;
    }
    second = 1;
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('does not rule out a form just because the first button is inert', async () => {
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
<button type="button">noop</button>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    const hits = reported(findings, 'form-half-apply');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((finding) => finding.verdict !== 'FALSE_POSITIVE_RULED_OUT')).toBe(true);
  });

  it('flags an async attach on the unused side of ||', async () => {
    const root = fixture({
      'src/OrAttach.svelte': `<script>
  let on = true;
  function safe(node) {
    node.textContent = 'ok';
    return () => {};
  }
  function paint(node) {
    fetch('/frame').then(() => {
      node.textContent = 'late';
    });
    return () => {};
  }
</script>
<div {@attach safe || paint}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel').length).toBeGreaterThan(0);
  });

  it('does not treat a load parameter named like the module cache as a cache read', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached = { n: 1 };

export function load({ cached }) {
  return { n: cached };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not treat a token comparison inside await as a stale-load guard', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let token = 0;

export async function load() {
  const data = await fetch('/x?ok=' + (token === 0));
  cached = data;
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not treat a bare token equality as a stale-load guard', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export async function load() {
  const data = await fetch('/x');
  if (seq === 0) cached = data;
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a form when rollback is split across unrelated catches', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    try {
      console.log('prep');
    } catch {
      first = 0;
    }
    await fetch('/save');
    first = 1;
    try {
      throw new Error('mid');
    } catch {
      second = 0;
      return;
    }
    second = 1;
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('flags lifecycle async work consumed by for-await', async () => {
    const root = fixture({
      'src/Stream.svelte': `<script>
  import { work } from 'some-external-pkg';
  let n = \$state(0);
  \$effect(() => {
    (async () => {
      for await (const _ of work()) n = 1;
    })();
  });
</script>
<p>{n}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'effect-async-no-cancel').length).toBeGreaterThan(0);
  });

  it('still flags a module cache when a nested local reuses the same name', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;

export async function load() {
  const data = await fetch('/x');
  {
    const cached = data;
    void cached;
  }
  cached = data;
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not flag a load that writes the cache only when the token matches', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export async function load() {
  const mine = ++seq;
  const data = await fetch('/x');
  if (mine === seq) cached = data;
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not treat a nested factory return as the attach body', async () => {
    const root = fixture({
      'src/Factory.svelte': `<script>
  function makeAttach() {
    const unused = () => {
      return (node) => {
        fetch('/frame').then(() => {
          node.textContent = 'late';
        });
      };
    };
    void unused;
    return (node) => {
      node.textContent = 'ok';
    };
  }
</script>
<div {@attach makeAttach()}></div>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'attach-async-no-cancel')).toHaveLength(0);
  });

  it('does not flag a then load that returns when the token mismatches', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export function load() {
  const mine = ++seq;
  return fetch('/x').then((data) => {
    if (mine !== seq) return cached;
    cached = data;
    return cached;
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not flag a store form whose try writes are restored with set', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  import { writable } from 'svelte/store';
  const first = writable(0);
  const second = writable(0);
  const save = async () => {
    await fetch('/save');
    try {
      first.set(1);
      second.set(1);
      throw new Error('mid');
    } catch {
      first.set(0);
      second.set(0);
    }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{$first}{$second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('does not flag a form whose catch rolls back writes made before the try', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('still flags a form when an unrelated catch restores cells after helper writes', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    const reset = () => {
      first = 0;
      second = 0;
    };
    void reset;
    try {
      console.log('prep');
    } catch {
      first = 0;
      second = 0;
    }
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
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('still flags a then load that returns on match and writes on mismatch', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export function load() {
  const mine = ++seq;
  return fetch('/x').then((data) => {
    if (mine === seq) return cached;
    cached = data;
    return cached;
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not treat a later shadowed write as an unguarded cache write', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export async function load() {
  const mine = ++seq;
  const data = await fetch('/x');
  if (mine === seq) cached = data;
  {
    let cached = 0;
    cached = 1;
    void cached;
  }
  return 1;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not flag a named then handler that returns on token mismatch', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export function load() {
  const mine = ++seq;
  function apply(data) {
    if (mine !== seq) return cached;
    cached = data;
    return cached;
  }
  return fetch('/x').then(apply);
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('still flags a load that reads the module cache as a for-of iterable', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached = [1];

export function load() {
  for (const cached of cached) {
    void cached;
  }
  return {};
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a then load whose catch writes the module cache', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export function load() {
  const mine = ++seq;
  return fetch('/x').then((data) => {
    if (mine !== seq) return cached;
    cached = data;
    return cached;
  }).catch(() => {
    cached = { n: 0 };
    return cached;
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a then load that writes the cache again after the promise', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

export function load() {
  const mine = ++seq;
  fetch('/x').then((data) => {
    if (mine === seq) cached = data;
  }).catch(() => {});
  cached = { n: 0 };
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a then load whose helper writes the cache', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;

function apply(data) {
  cached = data;
}

export function load() {
  const mine = ++seq;
  return fetch('/x').then((data) => {
    if (mine === seq) cached = data;
    apply(data);
    return cached;
  });
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not flag a then form whose catch rolls back every write', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/load');
    fetch('/save').then(() => {
      first = 1;
      second = 1;
      try {
        throw new Error('mid');
      } catch {
        first = 0;
        second = 0;
      }
    });
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('does not flag a nested helper whose catch rolls back every write', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    const apply = () => {
      first = 1;
      second = 1;
      try {
        throw new Error('mid');
      } catch {
        first = 0;
        second = 0;
      }
    };
    await fetch('/save');
    apply();
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('does not flag a form whose catch rolls back helper writes too', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    const extra = () => { first = 1; };
    extra();
    try { throw new Error('mid'); } catch { first = 0; second = 0; }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('does not flag a form whose catch rolls back through a nested helper', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    try { throw new Error('mid'); } catch {
      const reset = () => { first = 0; second = 0; };
      reset();
    }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('does not flag a load whose helper returns on token mismatch', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;
function apply(data, mine) {
  if (mine !== seq) return cached;
  cached = data;
  return cached;
}
export async function load() {
  const mine = ++seq;
  const data = await fetch('https://example.test/x');
  return apply(data, mine);
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not treat an uncalled nested helper as a cache write', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;
function apply() {
  cached = { n: 0 };
}
export async function load() {
  const unused = () => { apply(); };
  void unused;
  const mine = ++seq;
  const data = await fetch('https://example.test/x');
  if (mine === seq) cached = data;
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not treat an uncalled nested read as a module cache load', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached = { n: 1 };
export function load() {
  const unused = () => cached;
  void unused;
  return { n: 1 };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('does not crash verify when load starts a floating fetch', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export function load() {
  fetch('/x');
  cached = { n: 1 };
  return cached;
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not flag a nested helper whose then handler returns on token mismatch', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
let seq = 0;
export function load() {
  const mine = ++seq;
  const run = () => fetch('/x').then((data) => {
    if (mine !== seq) return cached;
    cached = data;
    return cached;
  });
  return run();
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('flags a load that writes the module cache through an object method', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
const api = {
  apply(data) {
    cached = data;
  }
};
export async function load() {
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load that writes the module cache through Function.call', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
function apply(data) {
  cached = data;
}
export async function load() {
  const data = await fetch('/x');
  apply.call(null, data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a form when a then callback writes after rollback', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    try {
      first = 1;
      second = 1;
      fetch('/later').then(() => { first = 1; });
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('still flags a form when a later catch writes one cell after rollback', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    try {
      throw new Error('later');
    } catch {
      first = 1;
    }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('still flags a form when a helper writes after the catch', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    const extra = () => { first = 1; };
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    extra();
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('still flags a form when a forEach writes after the catch', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    [1].forEach(() => { first = 1; });
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('does not flag a form whose forEach writes are rolled back', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    await fetch('/save');
    [1].forEach(() => { first = 1; });
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply')).toHaveLength(0);
  });

  it('flags a load that writes the module cache through a shadowed object method', async () => {
    const root = fixture({
      'src/routes/+page.ts': `function decoy() {
  const api = { apply() {} };
  void api;
}
const api = {
  apply(data) {
    cached = data;
  }
};
let cached;
export async function load() {
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load that writes the module cache through this.method', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
const api = {
  apply(data) {
    this.write(data);
  },
  write(data) {
    cached = data;
  }
};
export async function load() {
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a form when this.extra writes after the catch', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    const api = {
      extra() { first = 1; },
      run() { this.extra(); }
    };
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    api.run();
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('still flags a form when a wrapper calls the writer after the catch', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const save = async () => {
    const extra = () => { first = 1; };
    const wrap = () => { extra(); };
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    wrap();
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('still flags a form when a script-level helper writes after the catch', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  const extra = () => { first = 1; };
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    extra();
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('flags a load whose nested helper writes the cache through an enclosing object', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  const api = {
    apply(data) {
      cached = data;
    }
  };
  const helper = (data) => {
    api.apply(data);
  };
  const data = await fetch('/x');
  helper(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('still flags a form when a shared method later writes through this', async () => {
    const root = fixture({
      'src/Form.svelte': `<script>
  let first = \$state(0);
  let second = \$state(0);
  function run() { this.extra(); }
  const idle = { extra() {}, run };
  const writer = { extra() { first = 1; }, run };
  const save = async () => {
    await fetch('/save');
    first = 1;
    second = 1;
    try {
      throw new Error('mid');
    } catch {
      first = 0;
      second = 0;
    }
    idle.run();
    writer.run();
  };
</script>
<button onclick={() => save()}>save</button>
<p>{first}{second}</p>`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'form-half-apply').length).toBeGreaterThan(0);
  });

  it('does not flag a load whose helper parameter shadows an enclosing cache writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  const api = {
    apply(data) {
      cached = data;
    }
  };
  const helper = (api, data) => {
    api.apply(data);
  };
  const data = await fetch('/x');
  helper({ apply() {} }, data);
  void api;
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('flags a load whose for-of binding does not hide a later cache write', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  const api = {
    apply(data) {
      cached = data;
    }
  };
  for (const api of [{ apply() {} }]) {
    void api;
  }
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose block function declaration does not hide a later cache write', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  const api = {
    apply(data) {
      cached = data;
    }
  };
  {
    function api() {}
    void api;
  }
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not flag a load whose later var redeclaration replaces the cache writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  var api = {
    apply(data) {
      cached = data;
    }
  };
  var api = { apply() {} };
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('flags a load whose later var redeclaration writes the cache', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  var api = { apply() {} };
  var api = {
    apply(data) {
      cached = data;
    }
  };
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load that uses a var writer before a later inert redeclaration', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  var api = {
    apply(data) {
      cached = data;
    }
  };
  const data = await fetch('/x');
  api.apply(data);
  var api = { apply() {} };
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose conditional var redeclaration may leave the cache writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load(event) {
  var api = {
    apply(data) {
      cached = data;
    }
  };
  if (event.flag) {
    var api = { apply() {} };
  }
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose initializer-less var keeps the cache writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  var api = {
    apply(data) {
      cached = data;
    }
  };
  var api;
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose object method identifier can still be a var writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
function inert() {}
function write(data) {
  cached = data;
}
export async function load(event) {
  var apply = inert;
  if (event.flag) {
    var apply = write;
  }
  const api = { apply };
  const data = await fetch('/x');
  api.apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose nested helper still calls an earlier var writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load() {
  var api = {
    apply(data) {
      cached = data;
    }
  };
  const helper = () => {
    api.apply(data);
  };
  const data = await fetch('/x');
  helper();
  var api = { apply() {} };
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('does not flag a load by pairing one var object method with another receiver', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
export async function load(event) {
  var api = {
    run() {
      this.extra();
    },
    extra() {}
  };
  if (event.flag) {
    var api = {
      run() {},
      extra() {
        cached = 1;
      }
    };
  }
  const data = await fetch('/x');
  api.run();
  void data;
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load')).toHaveLength(0);
  });

  it('flags a load whose later alias can still reach a var writer', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
function inert() {}
function write(data) {
  cached = data;
}
export async function load(event) {
  var target = inert;
  var apply = target;
  if (event.flag) {
    var target = write;
    var apply = target;
  }
  const data = await fetch('/x');
  apply(data);
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose nested caller shadows an alias target', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
function write(data) {
  cached = data;
}
export async function load() {
  var apply = write;
  const helper = () => {
    var write = () => {};
    apply(data);
  };
  const data = await fetch('/x');
  helper();
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });

  it('flags a load whose nested caller shadows a method alias target', async () => {
    const root = fixture({
      'src/routes/+page.ts': `let cached;
function write(data) {
  cached = data;
}
export async function load() {
  const api = { apply: write };
  const helper = () => {
    var write = () => {};
    api.apply(data);
  };
  const data = await fetch('/x');
  helper();
  return { ok: true };
}
`
    });
    const { findings } = await verifyRepo(root);
    expect(reported(findings, 'kit-stale-load').length).toBeGreaterThan(0);
  });
});
