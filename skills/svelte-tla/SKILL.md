---
name: svelte-tla
description: Check a Svelte 5 repo against bounded TLA+ models of $state, $derived, $effect, untrack, createSubscriber, and onMount. Use when you need find, explain, check, conform, or verify, or when a counterexample trace must be read in Svelte steps.
---

# svelte-tla

Use this skill mid-task when a Svelte 5 change touches `$state`, `$derived`, `$effect`, `untrack`, `createSubscriber`, or `onMount`. A pass is **checked at bounds**. Name the family, the `.cfg` constants, and what you did not run.

## Install

Install from this checkout or a packed `svelte-tla-0.0.1.tgz`. Do not `bun add svelte-tla` from npm: that name currently resolves to an unrelated `0.0.0` placeholder.

```sh
bun add -d /path/to/svelte-tla-0.0.1.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla --help
```

If the bin is missing, the package did not build `dist/`. Read the skill path printed by `--help`.

## Find and explain

```sh
svelte-tla list
svelte-tla find $effect
svelte-tla explain createSubscriber
svelte-tla explain onMount
svelte-tla explain '$state'
```

`explain` names the family, the invariants, and the model directory. Lookup runs no check.

## Check models

```sh
svelte-tla check
svelte-tla check --only state
```

Java, TLC, and `tla2tools` are rejected. The default checker is everystate.

## Verify a repo

```sh
svelte-tla verify --repo .
svelte-tla verify --repo . --json
```

`verify` walks `.svelte`, `.svelte.ts`, `.svelte.js`, and rune-bearing `.ts`/`.js` files. It parses each file with `svelte/compiler` and reports hazards as `file:line hazard contract verdict message`. `--json` prints `{ findings, exit }`. A static hit starts as `NEEDS_RUNTIME_CHECK`. Runtime confirmation can promote `CONFIRMED_BUG` or mark `FALSE_POSITIVE_RULED_OUT`. A cleanup that reads a live ref, like a carousel `api.off` on destroy, is not a confirmed bug.

## Conform a trace

```sh
svelte-tla conform state --trace run.jsonl
```

Each JSONL line is a `TraceObservation`: optional `action`, required `state`. The first line is the initial state.

## Read a failure

Exit 12 means an invariant failed. A conform mismatch means the recorded run is not a behaviour of the model.

Read the printed counterexample. `/statechart` is the name of the trace view. Retell each step in Svelte words: a `$state` write, `flushSync`, a `$derived` read, an `$effect` run, `onMount`, a `createSubscriber` start or stop.

Then decide whether the code broke the promise or the model allowed a step the code cannot take. Do not weaken an invariant to get a pass.

Mutants in `models/*/*.mutants.json` flip one action so a named invariant fails. A check that cannot fail is not evidence.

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
| on-mount | `onMount` and its cleanup | MountRunsOnce, CleanOnUnmount, CleanupOnce |

SYNC_COMMIT: e1806ad86bbad582fd15682144783206c53170e9

Move `SYNC_COMMIT` forward only after you confirm the models still describe `svelte@5.59.2` at that commit.

## Out of scope

This skill does not model `$state.raw`, `$state.snapshot`, async runes, attachments, transitions, SSR, or SvelteKit.
