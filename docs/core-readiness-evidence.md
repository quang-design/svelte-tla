# svelte-tla 0.5.0 core-readiness evidence

Goal: reframe for **Svelte core maintainers**, ship `svelte-tla conformance --svelte-path`, prove against a real `sveltejs/svelte` checkout, keep private (no npm publish).

Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4` (`svelte.version`, `kit.version`).

Reframe: [reframe.md](reframe.md).

## 0.5.0 — local Svelte conformance oracle

| Audience | Command | Runtime |
| --- | --- | --- |
| App / library authors | `verify --repo .` | pin `5.59.2` |
| Svelte core | `conformance --svelte-path <packages/svelte>` | unreleased checkout |

### CLI

```text
svelte-tla conformance [--svelte-path <dir>] [--kit-path <dir>] [--only <family>] [--seed <n>] [--json]
```

Env: `SVELTE_TLA_SVELTE_PATH`, `SVELTE_TLA_KIT_PATH`. Also accepted on `verify`.

Resolved path + `package.json` version are printed. Failures exit `1` with a minimal counterexample trace.

### Proof against `sveltejs/svelte` (gitignored)

Shallow clone: `evals/repos/svelte` (`--depth 1`, never committed).

| Field | Value |
| --- | --- |
| SHA | `27792bd0186a7e0ba05f4e0eb0159ca0e145fa60` |
| `packages/svelte` version | `5.63.0` |
| Command | `svelte-tla conformance --svelte-path evals/repos/svelte/packages/svelte` |
| Result | models `19/19`, fuzz `95/95` (seeds `1,2,3,7,11`) — **ok** |

Citation check on local tree (DOM init required for mount families): side-effect `import 'svelte/internal/init-operations'` rewritten to the override file URL so `init_operations` runs (`packages/svelte/src/internal/client/dom/operations.js:44`, `errors.js:357` `invalid_bundler_config`).

### Synthetic regression (must fail)

Copied `packages/svelte` → `/tmp/svelte-broken`, replaced `flushSync` in `src/internal/client/reactivity/batch.js` with a callback-only no-op (no batch drain).

```text
svelte-tla conformance --svelte-path /tmp/svelte-broken --only state --seed 1
→ exit 1
counterexample: fuzz family=state seed=1 status=mismatch
message=Flush can happen here, but it does not produce the observed values.
```

### Default pin still green

`svelte-tla conformance --only state --seed 1` → `svelte: 5.59.2 (pin)` ok.

## 0.3.1 → 0.4.0 (verify corpus)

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

## Root-cause fixes (0.4.0)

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

## Families

19 model families, 115+ mutants, everystate/`tla` distinct counts match, fuzz seeds `1,2,3,7,11`.

## Packaging smoke

### Bun

```text
bun 1.5.0
svelte-tla help
svelte-tla conformance --only state --seed 1
svelte-tla conformance --svelte-path <path> --only state --seed 1
```

### Node >=22

```text
node v22.24.0
svelte-tla help
svelte-tla conformance --only state --seed 1
svelte-tla conformance --svelte-path <path> --only state --seed 1
```

## Hygiene

`git status` must show zero foreign source under `evals/`. Shallow clones stay gitignored under `evals/repos/`.
