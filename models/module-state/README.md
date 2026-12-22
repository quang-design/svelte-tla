# module-state

Bounded model of module-level `$state` and class fields in `.svelte.js` / `.svelte.ts`.

Checked at `MaxN=1`, `MaxRuns=2`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/compiler/index.js:104` `compileModule`
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/VariableDeclaration.js:129` `$state` and `$state.raw` declarations
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/CallExpression.js:24` `$state` transform
- `/workspace/node_modules/svelte/src/internal/client/reactivity/sources.js:98` `state`
- Docs: https://svelte.dev/docs/svelte/svelte-js-files

`compileModule` turns runes in a `.svelte.js` module into client sources. A module `$state` write is visible to every reader of that module. A class field `$state` is reactive on the instance.

## Implied, pruned from `.cfg`

- `SharedModule` is the same claim as `ModuleCleanSees`. One `seenM` stands for every reader of the module binding.

## Invariants

TypeOK, ModuleCleanSees, ClassCleanSees.
