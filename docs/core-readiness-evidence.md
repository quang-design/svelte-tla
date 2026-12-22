# svelte-tla 0.1.0 core-readiness evidence

Goal: reliable enough for Svelte core engineers to run on real Svelte 5 code without inventing bugs.

Pinned runtime: `svelte@5.59.2` (installed `node_modules/svelte`). Citations use that tree, not a floating `main` clone.

## 1. Svelte 5.59.2 file/line mapping

| Contract | Source |
| --- | --- |
| `$state` / `internal_set` | `src/internal/client/reactivity/sources.js:98`, `:202` |
| `===` / NaN equality | `src/internal/client/reactivity/equality.js:4` |
| `CLEAN` / `DIRTY` / `MAYBE_DIRTY` | `src/internal/client/constants.js:32-34` |
| `derived()` starts DIRTY | `src/internal/client/reactivity/deriveds.js:71-72` |
| derived status / dirty check | `src/internal/client/reactivity/status.js:18`, `runtime.js:291` |
| throw commits deps / ERROR_VALUE | `runtime.js:609`, `:1425` |
| `$effect` / `$effect.pre` / `$effect.root` | `effects.js:209`, `:249`, `:269` |
| `$effect.tracking()` | `effects.js:191` |
| `flushSync` | `batch.js:1592` |
| `tick` then `flushSync` | `runtime.js:1229-1244` |
| `untrack` | `runtime.js:1562` |
| `createSubscriber` | `src/reactivity/create-subscriber.js:54` |
| `onMount` cleanup typeof trap | `src/index-client.js:91`, `:100-101` |

Each family README under `models/*/README.md` repeats these citations next to the encoded actions. Implied invariants pruned from `.cfg` are labeled there (`PreBeforeEffect`, `StopAfterLast`, `AsyncCleanupIgnored`).

## 2. Fuzz conformance

Command: `bun test --conditions=browser tests/fuzz.test.ts`

| Metric | Value |
| --- | ---: |
| Seeds | 5 (`1,2,3,7,11`) |
| Families | 6 |
| Traces | 30 |
| Ops | 168 |
| Conform failures | 0 |

Harness: `src/harness/fuzz.ts` runs random bounded ops against real `svelte@5.59.2` (`--conditions=browser`) and checks every trace with `everystate conform`.

Model defects found and fixed during grounding (not product bugs):

- Destroying `$effect.root` before the first flush skipped `$effect.pre` cleanup.
- `WriteThrow` / `ReadEq` derived edge cases.
- Async `onMount` remounts broke the old MountRunsOnce/CleanOnUnmount pair; replaced with `CleanupBalance`.

## 3. everystate vs tla-ts state counts

Command: `bun test --conditions=browser tests/crosscheck.test.ts`

| Family | everystate | tla | distinct states |
| --- | --- | --- | ---: |
| state | ok | success | 40292 |
| derived | ok | success | 301860 |
| effect | ok | success | 27864 |
| untrack | ok | success | 21132 |
| create-subscriber | ok | success | 434 |
| on-mount | ok | success | 13 |

No checker discrepancy: identical pass/fail and identical distinct counts.

## 4. Mutant matrix

Every `.cfg` invariant has a mutant that fails that named invariant (`tests/mutants.test.ts`).

| Family | Mutants |
| --- | ---: |
| state | 6 |
| derived | 10 |
| effect | 11 |
| untrack | 8 |
| create-subscriber | 7 |
| on-mount | 4 |
| **total** | **46** |

## 5. Generic `verify --repo`

AST discovery via `svelte/compiler` (`src/verify/discover.ts`). Hazard detectors in `src/verify/hazards.ts`. Runtime confirmation in `src/verify/runtime.ts`. No hardcoded filenames on the verify path.

### Precision across six audited repos

Details: [audit-triage.md](audit-triage.md), [audit-findings.json](audit-findings.json).

| repo | SHA | files | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 90 | 2 | 0 | 2 | 0 |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 768 | 7 | 0 | 7 | 0 |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 21 | 1 | 0 | 1 | 0 |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 43 | 0 | 0 | 0 | 0 |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 37 | 1 | 0 | 0 | 1 |
| how-to-pass-reactive-props-to-a-svelte-app | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 |

Totals after precision fixes: 11 findings, **0 CONFIRMED_BUG**.

Before fixes: 16 findings, 10 `CONFIRMED_BUG` from synthetic snippets. Reproduced fraction on that sample: **0/10**. Analyzer fixed so failed mounts stay `NEEDS_RUNTIME_CHECK`.

### Confirmed bugs

None in the six audited public repos after runtime triage.

### False positives ruled out

- `bluesky-client` `src/lib/components/ui/carousel/carousel.svelte:77` at `4ff6ebd…`: live-ref `api.off` cleanup. Verdict `FALSE_POSITIVE_RULED_OUT`. Standalone live-ref cleanup ran once on unmount.
- Baseline synthetic confirms on mode-watcher derived DOM write, runed deferred ResizeObserver write, bits-ui calendar/floating `set`/`add`/deferred callbacks, and guarded effects. See [audit-triage.md](audit-triage.md).

### Remaining gaps

- Docs mounts that import unstubbed library exports stay `NEEDS_RUNTIME_CHECK`.
- `.svelte.ts` modules are not mounted.
- Guarded `$effect` read/write patterns can still be flagged statically.
- `untrack` writes inside `$derived` are flagged though Svelte allows them.
- mode-watcher `setAttribute` DOM writes are not treated as mutating methods.

## 6. Packaging smoke (Bun + Node)

Version `0.1.0`. Pack includes `bin`, `dist`, `models`, `skills`, `README.md`.

### Bun smoke

```text
=== bun help ===
svelte-tla help
svelte-tla list
svelte-tla find [query]
svelte-tla explain <family-or-api>
svelte-tla check [--only <family>]
svelte-tla conform <family> --trace <file.jsonl>
svelte-tla verify --repo <path> [--json]

Skill: /tmp/svelte-tla-smoke-bun/node_modules/svelte-tla/skills/svelte-tla/SKILL.md
=== bun list ===
state: TypeOK, CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce
derived: TypeOK, UnreadZero, CacheHit, RunBound, GlitchFree, SameGeneration, UnreadDirty, ThrowCached, StaleTrackAlt, MaybeDirtySkip
effect: TypeOK, PreMatchesEffect, CleanupOrder, DestroyCleans, LiveCleans, OrderPreThenEffect, DepsFromLastRun, LastDepsValue, TrackingInEffect, InnerWriteDrains, DestroySkipsDirtyRerun
untrack: TypeOK, IgnoredDoesNotSubscribe, CleanSeesLatest, FlushSeesIgnored, UnreadZero, DerivedUnreadZero, DerivedCleanSeesLatest, DerivedUnreadDirty
create-subscriber: TypeOK, StartOnTrack, NoStartUntilTrack, SharedStart, PendingStopIdle, UpdateDirties, ReenterNoRestart
on-mount: TypeOK, CleanupOnce, KeptIffSyncMounted, CleanupBalance
=== bun explain ===
$state -> state
$state reads, writes, === equality, NaN bump, batching, and flushSync.
invariants: TypeOK, CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce
checked at bounds in models/state/
=== bun check state ===
state: ok (exit 0)
=== bun verify fixture ===
src/App.svelte:4 async-onmount-cleanup svelte/src/index-client.js:101 CONFIRMED_BUG async onMount returns a cleanup function; Svelte ignores a Promise return
=== bun find onMount ===
on-mount -> on-mount: onMount runs after mount. A returned cleanup runs on unmount.
onMount -> on-mount: onMount runs after mount. A returned cleanup runs on unmount.
=== bun conform state ===
state: ok (exit 0)
```

### Node >=22 smoke

```text
node v22.24.0
=== node help ===
svelte-tla help
svelte-tla list
svelte-tla find [query]
svelte-tla explain <family-or-api>
svelte-tla check [--only <family>]
svelte-tla conform <family> --trace <file.jsonl>
svelte-tla verify --repo <path> [--json]

Skill: /tmp/svelte-tla-smoke-node/node_modules/svelte-tla/skills/svelte-tla/SKILL.md
=== node list ===
state: TypeOK, CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce
derived: TypeOK, UnreadZero, CacheHit, RunBound, GlitchFree, SameGeneration, UnreadDirty, ThrowCached, StaleTrackAlt, MaybeDirtySkip
effect: TypeOK, PreMatchesEffect, CleanupOrder, DestroyCleans, LiveCleans, OrderPreThenEffect, DepsFromLastRun, LastDepsValue, TrackingInEffect, InnerWriteDrains, DestroySkipsDirtyRerun
untrack: TypeOK, IgnoredDoesNotSubscribe, CleanSeesLatest, FlushSeesIgnored, UnreadZero, DerivedUnreadZero, DerivedCleanSeesLatest, DerivedUnreadDirty
create-subscriber: TypeOK, StartOnTrack, NoStartUntilTrack, SharedStart, PendingStopIdle, UpdateDirties, ReenterNoRestart
on-mount: TypeOK, CleanupOnce, KeptIffSyncMounted, CleanupBalance
=== node explain ===
onMount -> on-mount
onMount runs after mount. A returned cleanup runs on unmount.
invariants: TypeOK, CleanupOnce, KeptIffSyncMounted, CleanupBalance
checked at bounds in models/on-mount/
=== node check ===
on-mount: ok (exit 0)
=== node verify fixture ===
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 4,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: async onMount cleanup did not run after unmount"
    }
  ],
  "exit": 1
}
=== node find ===
effect -> effect: $effect.pre before $effect, cleanup order, destroy, and last-run deps.
$effect -> effect: $effect.pre before $effect, cleanup order, destroy, and last-run deps.
$effect.pre -> effect: $effect.pre before $effect, cleanup order, destroy, and last-run deps.
$effect.root -> effect: $effect.pre before $effect, cleanup order, destroy, and last-run deps.
=== node conform ===
state: ok (exit 0)
```

## 7. Local CI

```sh
bun run ci
```

Result at ship time: typecheck pass, **135** tests pass, `svelte-tla check` ok for six families, `dist/` built.

## 8. Official docs / source citations

- [Svelte `onMount`](https://svelte.dev/docs/svelte/lifecycle-hooks#onMount)
- [Svelte `$effect`](https://svelte.dev/docs/svelte/$effect)
- [Svelte `$derived`](https://svelte.dev/docs/svelte/$derived)
- [Svelte `createSubscriber`](https://svelte.dev/docs/svelte/svelte-reactivity#createSubscriber)
- [kitten/react-tla](https://github.com/kitten/react-tla)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts) / [tla](https://www.npmjs.com/package/tla)
