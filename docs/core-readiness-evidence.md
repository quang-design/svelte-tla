# svelte-tla 0.3.1 core-readiness evidence

Goal: cut `NEEDS_RUNTIME_CHECK` across the 18-repo corpus by fixing root causes in derived detection, mount props, stubs, and createSubscriber confirmation. Keep zero false `CONFIRMED_BUG`. Private package. Not published to npm.

Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4` (`svelte.version`, `kit.version`).

## 0.3.0 → 0.3.1

| Metric | 0.3.0 | 0.3.1 |
| --- | ---: | ---: |
| files scanned | 8600 | 8600 |
| findings | 144 | 103 |
| CONFIRMED_BUG | 1 | 1 |
| NEEDS_RUNTIME_CHECK | 118 | 72 |
| FALSE_POSITIVE_RULED_OUT | 25 | 30 |

Full table: [audit-triage.md](audit-triage.md), [audit-findings.json](audit-findings.json).

## Confirmed real bug

**shadcn-svelte** `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204` at `bca34ee5996de4a66df8be376961b09a1d95cdb2`.

Hazard `effect-async-no-cancel`. Runtime: unmount before `getUserMedia` resolve leaves tracks live (`stopCalls=0`, `callbacksAfterUnmount=2`); control `stopCalls=1`. Manual harness agrees. Contract class: async work after destroy (`svelte/src/index-client.js:101` onMount Promise trap is the same cleanup-after-await family).

## Root-cause fixes

| Gap | Fix | Citation |
| --- | --- | --- |
| 42 derived NEEDS (many local/`classList` false alarms) | Static detection only flags `$state`/`$props` writes; success without throw → FP | `svelte/src/internal/client/reactivity/sources.js:149` `check_mutation` |
| svelte-sonner Toast missing props | Retry mount with deep Proxy props | general |
| zod/`forceSimulation` chain failures | Chainable/constructible/iterable Proxy stubs | general |
| lucide named icons missing | lucide/phosphor → namedStub + proxy rewrite | general |
| Persisted `#key` createSubscriber extract crash | Compile-time `svelte/reactivity` probe; exercise class in `user_effect` | general |
| Missing observers / WebGL in happy-dom | ResizeObserver, IntersectionObserver, matchMedia, WebGL stub | general |

## Families (unchanged)

19 model families, 115 mutants, everystate/`tla` distinct counts match, fuzz seeds `1,2,3,7,11`.

## Packaging smoke

### Bun

```text
bun 1.5.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
effect: ok (exit 0)
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 3,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: src/App.svelte async onMount returned a Promise cleanup that did not run after unmount"
    }
  ],
  "exit": 1
}
```

### Node >=22

```text
node v22.24.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
on-mount: ok (exit 0)
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 3,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: src/App.svelte async onMount returned a Promise cleanup that did not run after unmount"
    }
  ],
  "exit": 1
}
```

## Local CI

`bun run ci`: typecheck, full tests, 19-family check, build.
