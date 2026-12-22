# create-subscriber

Bounded model of `createSubscriber` start, shared readers, microtask stop, `update()`, `flushSync` draining a pending stop, and re-entrant subscribe inside `start`.

Checked at `MaxReaders=2`, `MaxRuns=3`.

## svelte@5.59.2

- `src/reactivity/create-subscriber.js:54` `createSubscriber`
- `src/reactivity/create-subscriber.js:65` `effect_tracking`
- `src/reactivity/create-subscriber.js:70` `untrack(() => start(...))`
- `src/reactivity/create-subscriber.js:76` `queue_micro_task`
- `src/reactivity/create-subscriber.js:82` stop when `subscribers === 0`
- `src/internal/client/dom/task.js:16` `queue_micro_task`
- `src/internal/client/dom/task.js:38` `flush_tasks`
- `src/internal/client/reactivity/batch.js:1608` `flushSync` runs `flush_tasks`

`start` runs under `untrack`, so a subscribe call inside `start` does not start again. The last reader schedules stop on a microtask. `flushSync` drains that task.

## Implied, pruned from `.cfg`

- `StopAfterLast` follows from `StartOnTrack`.

## Invariants

TypeOK, StartOnTrack, NoStartUntilTrack, SharedStart, PendingStopIdle, UpdateDirties, ReenterNoRestart.
