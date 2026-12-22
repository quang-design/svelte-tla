# untrack

Bounded model of `untrack` inside `$effect` and inside `$derived`.

Checked at `MaxN=2`, `MaxRuns=3`.

## svelte@5.59.2

- `src/internal/client/runtime.js:1562` `untrack`
- `src/internal/client/runtime.js:1271` tracking requires `active_reaction !== null && !untracking`
- `src/internal/client/reactivity/effects.js:191` `effect_tracking`
- `src/internal/client/reactivity/deriveds.js:71` `derived`

An ignored write does not dirty the reader. The next tracked run still sees the latest ignored value. The same rule holds for `$derived`.

## Invariants

TypeOK, IgnoredDoesNotSubscribe, CleanSeesLatest, FlushSeesIgnored, UnreadZero, DerivedUnreadZero, DerivedCleanSeesLatest, DerivedUnreadDirty.
