---
name: svelte-tla
description: Check a Svelte 5 repo against bounded TLA+ models of $state, $derived, $effect, untrack, createSubscriber, onMount, $state.raw, $props, onDestroy, context, attachments, reactive builtins, module state, and SSR. Use when you need find, explain, check, conform, or verify, or when a counterexample trace must be read in Svelte steps.
---

# svelte-tla

Use this skill mid-task when a Svelte 5 change touches `$state`, `$state.raw`, `$derived`, `$effect`, `$props`, `untrack`, `createSubscriber`, `onMount`, `onDestroy`, context, `{@attach}`, reactive builtins, module `$state`, or `render()` from `svelte/server`, or when a SvelteKit change touches `load`, `invalidate`, `goto`, `beforeNavigate`, form actions, `redirect`, `error`, or server shared state. A pass is **checked at bounds**. Name the family, the `.cfg` constants, and what you did not run.

## Install

Install from this checkout or a packed `svelte-tla-0.1.0.tgz`. Do not `bun add svelte-tla` or `npm install svelte-tla` from the public registry: that unscoped name currently resolves to an unrelated `0.0.0` placeholder owned by another maintainer.

```sh
bun add -d /path/to/svelte-tla-0.1.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla --help
```

Node 22+ also works after `npm pack` / `npm install ./svelte-tla-0.1.0.tgz svelte@5.59.2`. If the bin is missing, the package did not build `dist/`. Read the skill path printed by `--help`.

## One-prompt workflow

```
Read skills/svelte-tla/SKILL.md and check this Svelte 5 repo.
```

Then run `svelte-tla verify --repo .` (add `--json` for structured findings). For a model question, `find` / `explain` / `check --only <family>`.

## Find and explain

```sh
svelte-tla list
svelte-tla find $effect
svelte-tla explain createSubscriber
svelte-tla explain onMount
svelte-tla explain '$state'
```

`explain` names the family, the invariants, and the model directory. Lookup runs no check. Each family README cites exact `svelte@5.59.2` file:line symbols.

## Check models

```sh
svelte-tla check
svelte-tla check --only state
```

Java, TLC, and `tla2tools` are rejected. The default checker is everystate. Tests also run `tla` and assert matching pass/fail plus equal distinct state counts.

## Verify a repo

```sh
svelte-tla verify --repo .
svelte-tla verify --repo . --json
```

`verify` walks `.svelte`, `.svelte.ts`, `.svelte.js`, rune-bearing `.ts`/`.js` files, and SvelteKit route files (`+page.ts`, `+page.server.ts`, `+layout.ts`, `+layout.server.ts`, `+server.ts`, `hooks.server.ts`, `+page.svelte`, `+layout.svelte`). It parses with `svelte/compiler` and reports `file:line hazard contract verdict message`.

Hazards include async `onMount` cleanup traps, `$effect` cycles, async `$effect` without cancel, cleanup live-ref reads, `createSubscriber` lifecycle gaps, `$derived` side effects, swallowed Kit `redirect`/`error`, shared server module `$state`, async `beforeNavigate` cancel, stale `load` without `depends`, and module `$state` writes during SSR.

A static hit starts as `NEEDS_RUNTIME_CHECK`. Runtime confirmation can promote `CONFIRMED_BUG` or mark `FALSE_POSITIVE_RULED_OUT`. Confirmation executes the user file or an AST extract of that file against `svelte@5.59.2` or `@sveltejs/kit@2.70.4`. A cleanup that reads a live ref, like a carousel `api.off` on destroy, is not a confirmed bug. Guarded `$effect` cycles and `untrack` writes inside `$derived` are not confirmed bugs.

## Conform a trace

```sh
svelte-tla conform state --trace run.jsonl
```

Each JSONL line is a `TraceObservation`: optional `action`, required `state`. The first line is the initial state. Seedable fuzz in `src/harness/fuzz.ts` generates traces against real `svelte@5.59.2` and conforms them.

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
| state | `$state`, `===` equality, NaN, `flushSync`, `tick` | CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce |
| derived | lazy `$derived`, CLEAN/DIRTY/MAYBE_DIRTY, conditional deps, throws | UnreadZero, CacheHit, RunBound, GlitchFree, SameGeneration, UnreadDirty, ThrowCached, StaleTrackAlt, MaybeDirtySkip |
| effect | `$effect.pre`, `$effect`, `$effect.root`, tracking, inner write, teardown while dirty | PreMatchesEffect, CleanupOrder, DestroyCleans, LiveCleans, OrderPreThenEffect, DepsFromLastRun, LastDepsValue, TrackingInEffect, InnerWriteDrains, DestroySkipsDirtyRerun |
| untrack | `untrack` in `$effect` and `$derived` | IgnoredDoesNotSubscribe, CleanSeesLatest, FlushSeesIgnored, UnreadZero, DerivedUnreadZero, DerivedCleanSeesLatest, DerivedUnreadDirty |
| create-subscriber | `createSubscriber` start/stop/update/re-entry | StartOnTrack, NoStartUntilTrack, SharedStart, PendingStopIdle, UpdateDirties, ReenterNoRestart |
| on-mount | `onMount` sync cleanup and async Promise trap | CleanupOnce, KeptIffSyncMounted, CleanupBalance |
| state-raw | `$state.raw`, proxied `$state`, `$state.snapshot` | DeepCleanSees, RawReplaceSees, RawMutateSilent, SnapFreshCopy |
| props | `$props`, `$bindable` | BindSync, FlowDown, LocalHold |
| on-destroy | `onDestroy` paired with `onMount` | DestroyBalance, CleanupPairs |
| context | `setContext`, `getContext`, `hasContext` | ChildSeesParent, OverrideWins, HasMatchesGet, MissingIsUnset |
| attach | `{@attach}`, `createAttachmentKey` | CleanSeesN, LiveCleans, DestroyCleans |
| reactive-builtins | `SvelteMap`, `SvelteSet`, `SvelteURL`, `SvelteDate` | MapCleanSees, SetCleanSees, UrlCleanSees, DateCleanSees |
| module-state | `.svelte.js` module `$state` and class fields | ModuleCleanSees, ClassCleanSees |
| ssr | `render()` from `svelte/server` | EffectsSkip, MountSkip, DestroyEachRender, LeakAcrossRenders |
| kit-load | universal vs server `load`, `depends`, `invalidate`, stale loads | ServerUniversalNoDep, UnreadZero, IdleCommitted, RaceToken, StaleDropped, SkipKeepsIdle, HitReruns |
| kit-ssr-isolation | concurrent SSR requests and module-level `$state` | IsolatedA, IsolatedB, NoLeakWhenIsolated, LiveAHasSlot, LiveBHasSlot, LeakNeedsWriteA |
| kit-navigate | `goto`, `beforeNavigate` cancel, async cancel trap, `afterNavigate` | CancelKeepsUrl, AfterOnSuccess, NavigatingIffPending, BeforeOnGoto, AsyncLateNotCancelled, CompleteMovesUrl |
| kit-forms | form actions, `use:enhance`, `applyAction` ordering | SuccessOrder, FailureNoInvalidate, RedirectInvalidates, ErrorPage, ApplyOnDone, SubmittedPending |
| kit-control-flow | `redirect()` / `error()` swallowed in `try/catch` | SwallowBlocksKit, RedirectOnlyIfRedirect, ErrorOnlyIfHttp, RethrowHandled, UncaughtHandled |

Key Svelte citations (installed `svelte@5.59.2`):

- `src/index-client.js:91` `onMount` (`typeof cleanup === 'function'` ignores Promise returns)
- `src/internal/client/constants.js:32-34` `CLEAN` / `DIRTY` / `MAYBE_DIRTY`
- `src/internal/client/reactivity/deriveds.js:71` `derived`
- `src/internal/client/reactivity/effects.js:191` `effect_tracking`
- `src/internal/client/reactivity/batch.js:1592` `flushSync`
- `src/internal/client/runtime.js:1229` `tick`, `:1562` `untrack`
- `src/reactivity/create-subscriber.js:54` `createSubscriber`

Key SvelteKit citations (installed `@sveltejs/kit@2.70.4`):

- `src/runtime/client/client.js:932` `depends`, `:2368` `invalidate`, `:2394` `invalidateAll`, `:417` `_invalidate`
- `src/runtime/server/page/load_data.js:102` server `depends`, `:247` universal SSR `depends` is `noop`
- `src/runtime/client/client.js:2330` `goto`, `:2276` `beforeNavigate`, `:2259` `afterNavigate`
- `src/runtime/app/forms.js:80` `enhance`, `src/runtime/client/client.js:2595` `applyAction`
- `src/exports/index.js:75` `error`, `:90` `isHttpError`, `:112` `redirect`, `:129` `isRedirect`

SYNC_COMMIT: bea26984f88c30c0a99462b016c1c7bde8343d84

Move `SYNC_COMMIT` forward only after you confirm the models still describe `svelte@5.59.2` at that commit.

## Out of scope

This skill does not model async runes or transitions. SvelteKit coverage is the five `kit-*` families above, checked at the bounds in each `.cfg`.
