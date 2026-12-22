# ssr

Bounded model of `render()` from `svelte/server`.

Checked at `MaxN=1`, `MaxRuns=2`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/internal/server/index.js:71` `render`
- `/workspace/node_modules/svelte/src/server/index.js:1` `svelte/server` re-exports `render`
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/server/visitors/ExpressionStatement.js:14` `$effect` is removed from server output
- `/workspace/node_modules/svelte/src/index-server.js:8` `onDestroy` registers with the renderer
- `/workspace/node_modules/svelte/src/index-server.js:16` `onMount` is a noop
- `/workspace/node_modules/svelte/src/internal/server/renderer.js:531` `on_destroy`
- `/workspace/node_modules/svelte/src/internal/server/renderer.js:51` render work starts when `body` is read
- `/workspace/node_modules/svelte/src/internal/server/renderer.js:700` destroy callbacks run after render
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/server/visitors/CallExpression.js:39` server `$state` keeps the raw value
- Docs: https://svelte.dev/docs/svelte/svelte-server

`$effect` and `onMount` do not run during `render`. `render()` returns a lazy result. Reading `body` collects the HTML, then `onDestroy` runs once. Module-level `$state` is a plain binding on the server, so a write between renders leaks into the next `render`.

## Implied, pruned from `.cfg`

- `RenderSeesModule` is weaker than `LeakAcrossRenders` plus the write action. After a write, `lastBody` may lag until the next `Render`.

## Invariants

TypeOK, EffectsSkip, MountSkip, DestroyEachRender, LeakAcrossRenders.
