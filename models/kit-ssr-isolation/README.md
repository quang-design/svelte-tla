# kit-ssr-isolation

Bounded model of the SvelteKit SSR isolation contract. Module-level `$state` or a shared store mutated during one request is visible to a concurrent request. Per-request slots stay isolated.

Checked at `MaxN=1`.

## @sveltejs/kit@2.70.4

- [State management](https://svelte.dev/docs/kit/state-management): avoid shared state on the server
- `src/runtime/client/state.svelte.js:33` `$app/state` `page` is a module object on the client runtime
- Module-level `$state` in a shared server module is one heap slot for every concurrent request

`ReadIsoA` and `ReadIsoB` observe the per-request slot. `WriteSharedA`, `WriteSharedB`, `ReadSharedA`, and `ReadSharedB` are the leak path. `leaked` is true when request B reads a shared value that request A wrote.

## Invariants

TypeOK, IsolatedA, IsolatedB, NoLeakWhenIsolated, LiveAHasSlot, LiveBHasSlot, LeakNeedsWriteA.
