import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import { verifyRepo } from '../src/verify/index.ts';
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
    expect(ofHazard(findings, 'effect-async-no-cancel')).toHaveLength(0);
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
});
