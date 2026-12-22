# props

Bounded model of `$props` and `$bindable`.

Checked at `MaxN=1`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/compiler/phases/2-analyze/visitors/VariableDeclarator.js:126` `$bindable` marks `bindable_prop`
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/Program.js:110` bindable writes pass a mutation flag
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/VariableDeclaration.js:303` bindable props are listed for the parent setter
- `/workspace/node_modules/svelte/src/internal/client/reactivity/props.js:275` `prop`
- `/workspace/node_modules/svelte/src/internal/client/reactivity/props.js:277` `bindable = (flags & PROPS_IS_BINDABLE) !== 0`
- `/workspace/node_modules/svelte/src/internal/client/reactivity/props.js:393` a written non-bound prop becomes a local derived override
- Docs: https://svelte.dev/docs/svelte/$props and https://svelte.dev/docs/svelte/$bindable

A parent write always flows into the child. A child write on a `$bindable` prop updates the parent. A child write on a plain prop stays local until the parent writes again.

## Invariants

TypeOK, BindSync, FlowDown, LocalHold.
