# on-mount

Bounded model of `onMount` and the async cleanup trap.

Checked at `MaxRuns=2`.

## svelte@5.59.2

- `src/index-client.js:91` `onMount`
- `src/index-client.js:100` `const cleanup = untrack(fn)`
- `src/index-client.js:101` `if (typeof cleanup === 'function') return cleanup`

A synchronous cleanup runs on unmount. `async () => cleanup` returns a Promise, so `typeof cleanup === 'function'` is false and the cleanup is ignored.

## Implied, pruned from `.cfg`

- `AsyncCleanupIgnored` follows from `KeptIffSyncMounted`.
- `MountRunsOnce` and `CleanOnUnmount` do not hold across mixed sync/async remounts; `CleanupBalance` is the replacement.

## Invariants

TypeOK, CleanupOnce, KeptIffSyncMounted, CleanupBalance.
