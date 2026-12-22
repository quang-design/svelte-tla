# state

Bounded model of `$state` writes, `===` equality, NaN bumps, `flushSync`, and `tick`.

Checked at `MaxN=2`, `MaxRuns=6`.

## svelte@5.59.2

- `src/internal/client/reactivity/sources.js:98` `state`
- `src/internal/client/reactivity/sources.js:202` `internal_set`
- `src/internal/client/reactivity/equality.js:4` `equals`
- `src/internal/client/reactivity/batch.js:1592` `flushSync`
- `src/internal/client/runtime.js:1229` `tick`
- `src/internal/client/runtime.js:1240` `await Promise.resolve()`
- `src/internal/client/runtime.js:1244` `flushSync` after the tick microtask

`tick()` does not flush synchronously. `flushSync` drains pending writes in the same turn. Nested `flushSync(fn)` flushes, runs `fn`, then flushes again.

## Invariants

TypeOK, CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce.
