---
name: svelte-tla
description: Model-check Svelte 5 reactivity with the svelte-tla TLA+ families and everystate. Use when changing $state, $derived, $effect, untrack, or createSubscriber, or when a recorded run must match those models.
---

# svelte-tla

Use this skill when a change touches Svelte 5 `$state`, `$derived`, `$effect`, `$effect.pre`, `$effect.root`, `untrack`, or `createSubscriber`. The models describe client reactivity in `svelte@5.59.2`. A pass means every reachable state of the bounded model kept the listed invariants. It does not mean every Svelte program is correct.

v0 leaves out async runes, `onMount`, SSR, and SvelteKit.

## Run the checks

From the repo root:

```sh
pnpm check:models
pnpm check:conformance
node --import tsx src/cli.ts list
```

`pnpm check:models` runs `svelte-tla check` through everystate. Java, TLC, and `tla2tools` are rejected.

To check one family:

```sh
node --import tsx src/cli.ts check --only state
```

To check a recorded JSONL trace:

```sh
node --import tsx src/cli.ts conform state --trace run.jsonl
```

Each JSONL line is a `TraceObservation`: optional `action`, required `state`. Variable names match the family `.tla` file. The first line is the initial state.

Harness scenarios live in `src/harness/scenarios.ts`. They compile `.svelte.js` modules with `generate: 'client'` and run under `node --conditions=browser`.

## Read a failure

Exit 12 means an invariant failed. Exit 20 on `conform` means the trace is not a behaviour of the model.

Read every model-check result with `/statechart`. Retell the counterexample as Svelte steps: a write, a `flushSync`, a derived read, an effect run, a subscriber start or stop.

Then decide whether the code broke the promise or the model allowed a step the code cannot take. Do not weaken an invariant to get a pass.

Mutants in `models/*/*.mutants.json` flip one action so a named invariant fails. `pnpm test` runs those mutants. A check that cannot fail is not evidence.

## Bounds

Each `.cfg` sets small constants such as `MaxN` and `MaxRuns`. `CHECK_DEADLOCK FALSE` is set because a finished run can stop. The result is checked at those bounds.

## Coverage

| Family | Code | Invariants |
| --- | --- | --- |
| state | `$state` reads and writes, `===` equality, batching, `flushSync` | CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce |
| derived | lazy `$derived`, cache, diamond sink | UnreadZero, CacheHit, RunBound, GlitchFree, SameGeneration |
| effect | `$effect.pre`, `$effect`, cleanup, `$effect.root`, last-run deps | PreBeforeEffect, PreMatchesEffect, CleanupOrder, DestroyCleans, LiveCleans, OrderPreThenEffect, DepsFromLastRun, LastDepsValue |
| untrack | `untrack` reads | IgnoredDoesNotSubscribe, CleanSeesLatest, FlushSeesIgnored, UnreadZero |
| create-subscriber | `createSubscriber` | StartOnTrack, NoStartUntilTrack, SharedStart, StopAfterLast, PendingStopIdle, UpdateDirties |

SYNC_COMMIT: 2dba0cf0f47e09607fb0021c98689461eb99390c

Move `SYNC_COMMIT` forward only after you confirm the models still describe the code at that commit.

## Out of scope

This skill does not model `$state.raw`, `$state.snapshot`, `$derived` overrides, SvelteMap, attachments, transitions, or server rendering.
