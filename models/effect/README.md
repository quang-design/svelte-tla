# effect

Bounded model of `$effect.pre`, `$effect`, `$effect.root`, last-run deps, `$effect.tracking()`, a state write inside `$effect`, and teardown while dirty.

Checked at `MaxN=2`, `MaxRuns=3`.

## svelte@5.59.2

- `src/internal/client/reactivity/effects.js:209` `user_effect`
- `src/internal/client/reactivity/effects.js:249` `user_pre_effect`
- `src/internal/client/reactivity/effects.js:269` `effect_root`
- `src/internal/client/reactivity/effects.js:139` `$effect` is scheduled `DIRTY`
- `src/internal/client/reactivity/effects.js:143` `$effect.pre` runs at create
- `src/internal/client/reactivity/effects.js:191` `effect_tracking`
- `src/internal/client/reactivity/effects.js:449` `execute_effect_teardown`
- `src/internal/client/reactivity/effects.js:519` `destroy_effect`
- `src/internal/client/reactivity/batch.js:1592` `flushSync`
- `src/internal/client/reactivity/batch.js:1062` nested flush
- `src/internal/client/reactivity/sources.js:148` `check_mutation` allows writes in `$effect`
- `src/internal/client/runtime.js:1562` `untrack`
- `src/internal/client/errors.js:272` `flush_sync_in_effect` is defined; this version does not call it from `flushSync`

Destroying a root before the first user-effect flush still runs `$effect.pre` cleanup. Destroying a dirty effect runs teardown and does not rerun the effect. `$effect.tracking()` is true in the effect and false in `untrack`. `flush_sync_in_effect` is unused in 5.59.2; production `flushSync` inside `$effect` returned without throwing.

A write inside `$effect` reschedules that effect only when `is_runes()` is true (`src/internal/client/reactivity/sources.js:255`, `src/internal/client/context.js:234`). Importing a legacy component sets `legacy_mode_flag` (`src/internal/flags/legacy.js:3`). After that, a module `$effect.root` has no component context, so the same write does not rerun the effect. The runtime scenario mounts a runes component.

## Implied, pruned from `.cfg`

- `PreBeforeEffect` follows from `PreMatchesEffect`.

## Invariants

TypeOK, PreMatchesEffect, CleanupOrder, DestroyCleans, LiveCleans, OrderPreThenEffect, DepsFromLastRun, LastDepsValue, TrackingInEffect, InnerWriteDrains, DestroySkipsDirtyRerun.
