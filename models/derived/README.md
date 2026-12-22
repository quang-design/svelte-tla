# derived

Bounded model of lazy `$derived`, CLEAN/DIRTY/MAYBE_DIRTY, conditional deps, throws, diamond reads, and a maybe-dirty equal recompute.

Checked at `MaxN=1`, `MaxRuns=4`.

## svelte@5.59.2

- `src/internal/client/constants.js:32` `CLEAN = 1 << 10`
- `src/internal/client/constants.js:33` `DIRTY = 1 << 11`
- `src/internal/client/constants.js:34` `MAYBE_DIRTY = 1 << 12`
- `src/internal/client/reactivity/deriveds.js:71` `derived`
- `src/internal/client/reactivity/deriveds.js:72` new deriveds start `DERIVED | DIRTY`
- `src/internal/client/reactivity/status.js:18` `update_derived_status`
- `src/internal/client/runtime.js:291` `is_dirty`
- `src/internal/client/runtime.js:317` dirty when `dependency.wv !== dv[i]`
- `src/internal/client/runtime.js:609` throw still commits deps
- `src/internal/client/runtime.js:1425` `ERROR_VALUE` rethrows on read
- `src/internal/client/reactivity/batch.js:768` dependents marked `MAYBE_DIRTY`

A branch switch stops tracking the unread source. A throw is cached until a dependency write. If a parent derived recomputes to the same value, the child stays clean.

`$derived.by` compiles to the same `derived` call as `$derived` (`src/compiler/phases/3-transform/client/visitors/CallExpression.js:45`). The runtime scenarios already read through `$derived.by`, so this family covers both forms. Docs: https://svelte.dev/docs/svelte/$derived

## Invariants

TypeOK, UnreadZero, CacheHit, RunBound, GlitchFree, SameGeneration, UnreadDirty, ThrowCached, StaleTrackAlt, MaybeDirtySkip.
