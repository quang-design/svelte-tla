# on-destroy

Bounded model of client `onDestroy`, paired with `onMount`.

Checked at `MaxRuns=2`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/index-client.js:91` `onMount`
- `/workspace/node_modules/svelte/src/index-client.js:115` `onDestroy`
- `/workspace/node_modules/svelte/src/index-client.js:120` `onMount(() => () => untrack(fn))`
- `/workspace/node_modules/svelte/src/index-server.js:8` server `onDestroy` calls `renderer.on_destroy(fn)`
- `/workspace/node_modules/svelte/src/index-server.js:16` server `onMount` is a noop
- Docs: https://svelte.dev/docs/svelte/lifecycle-hooks

On the client, `onDestroy` runs on unmount after the `onMount` cleanup. It does not run at mount. Server `onDestroy` is modeled in the `ssr` family.

## Implied, pruned from `.cfg`

- `NoDestroyWhileIdle` is the unmounted half of `DestroyBalance`.
- `MountBeforeDestroy` follows from `DestroyBalance`.

## Invariants

TypeOK, DestroyBalance, CleanupPairs.
