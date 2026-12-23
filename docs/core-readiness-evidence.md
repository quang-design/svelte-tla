# svelte-tla 0.4.0 core-readiness evidence

Goal: reframe the two-problem product, then cut preventable `NEEDS_RUNTIME_CHECK` across the 18-repo / 8600-file corpus toward `< 10`, keeping zero false `CONFIRMED_BUG`. Private package. Not published to npm.

Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4` (`svelte.version`, `kit.version`).

Reframe: [reframe.md](reframe.md).

## 0.3.1 → 0.4.0

| Metric | 0.3.1 | 0.4.0 |
| --- | ---: | ---: |
| files scanned | 8600 | 8600 |
| findings | 103 | 88 |
| CONFIRMED_BUG | 1 | 1 |
| NEEDS_RUNTIME_CHECK | 72 | 7 |
| FALSE_POSITIVE_RULED_OUT | 30 | 80 |

### NEEDS buckets

| hazard | 0.3.1 | 0.4.0 |
| --- | ---: | ---: |
| effect-cleanup-stale-ref | 24 | 6 |
| effect-cycle | 20 | 0 |
| effect-async-no-cancel | 17 | 1 |
| kit-shared-module-state | 9 | 0 |
| module-ssr-leak | 2 | 0 |

Full table: [audit-triage.md](audit-triage.md), [audit-findings.json](audit-findings.json).

## Confirmed real bug (0 false confirms)

**shadcn-svelte** `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204` at `bca34ee5996de4a66df8be376961b09a1d95cdb2`.

Hazard `effect-async-no-cancel`. Runtime: unmount before `getUserMedia` resolve leaves tracks live (`stopCalls=0`, `callbacksAfterUnmount=2`); control `stopCalls=1`. Manual harness agrees. Citation family: async cleanup after await (`svelte/src/index-client.js:101`).

No additional `CONFIRMED_BUG` this pass. File-level `effect_update_depth_exceeded` on layerchart geo demos was reviewed and **not** promoted (idempotent `selectedPreset = null` clears; throw came from unrelated Chart/transform feedback under stubs).

## Root-cause fixes

| Gap | Fix | Citation / note |
| --- | --- | --- |
| `?url` / `?raw` import crashes | Asset query stubs in `compile-repo` | Vite asset queries |
| JSON string rewrite → Unterminated string | Skip `rewrite()` for `.json` emits | general |
| SSR `lifecycle_outside_component` | Emit `generate:'server'` against `svelte/src/index-server.js` | `svelte@5.59.2` package exports |
| threlte Canvas / getContext holes | Client `getContext`/`hasContext` shim + `fallbackContextMap` | mount `context` Map (`render.js` context option) |
| `InternSet.add` / stub collections | Set/Map methods + `*Set` construct → real collection stub | general |
| `$size` store mistaken for `.size` number | Stop treating prop name `size` as numeric length | threlte `useThrelte().size` |
| kit-shared / module-ssr stuck on NEEDS | Loadable modules → FP when no cross-call leak; SSR `render()` ×2 with context | Kit SSR isolation / `svelte/server` |
| effect-cycle false alarms | Guarded `!==` writes + idempotent falsy clears | effect update depth |
| effect-async cancel false alarms | Cancel names only count as effect-locals | `current` / `superseded` tokens |
| cleanup over never-reassigned `let` | Only `$state`/`$props` or lets reassigned in the effect | general |
| mounted async with no gum/fetch | FP when harness sees no post-unmount mutation | confirmer soundiness |

## Remaining NEEDS (7)

Documented in [audit-triage.md](audit-triage.md): incomplete toc/icon/codemirror/#lib/parent-texture harnesses and one inconclusive fetch late-resolve. Not preventable mount/import holes of the `?url` / Canvas / Set.add class.

## Families (unchanged)

19 model families, 115+ mutants, everystate/`tla` distinct counts match, fuzz seeds `1,2,3,7,11`.

## Packaging smoke

### Bun

```text
bun 1.5.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
effect: ok (exit 0)
```

### Node >=22

```text
node v22.24.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
on-mount: ok (exit 0)
```

## Hygiene

`git status` must show zero foreign source under `evals/`. Shallow clones stay gitignored under `evals/repos/`.
