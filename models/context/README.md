# context

Bounded model of `setContext`, `getContext`, and `hasContext`.

Checked at `MaxN=1`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/internal/client/context.js:102` `getContext`
- `/workspace/node_modules/svelte/src/internal/client/context.js:122` `setContext`
- `/workspace/node_modules/svelte/src/internal/client/context.js:149` `hasContext`
- `/workspace/node_modules/svelte/src/internal/shared/context.js:47` `get_or_init_context_map` copies the parent map
- `/workspace/node_modules/svelte/src/internal/server/context.js:30` server `getContext`
- `/workspace/node_modules/svelte/src/internal/server/context.js:43` server `setContext`
- `/workspace/node_modules/svelte/src/internal/server/context.js:58` server `hasContext`
- Docs: https://svelte.dev/docs/svelte/context

A child sees the nearest ancestor value. A child `setContext` overrides the parent for that child. `hasContext` is true exactly when `getContext` would find a value.

## Invariants

TypeOK, ChildSeesParent, OverrideWins, HasMatchesGet, MissingIsUnset.
