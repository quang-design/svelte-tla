# state-raw

Bounded model of `$state.raw`, proxied `$state`, and `$state.snapshot`.

Checked at `MaxN=1`, `MaxRuns=2`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/CallExpression.js:24` `$state.raw` skips `$.proxy`
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/CallExpression.js:33` `$state` wraps proxyable values in `$.proxy`
- `/workspace/node_modules/svelte/src/compiler/phases/2-analyze/visitors/CallExpression.js:116` `$state.raw` placement
- `/workspace/node_modules/svelte/src/internal/client/proxy.js:41` `proxy`
- `/workspace/node_modules/svelte/src/internal/shared/clone.js:21` `snapshot`
- `/workspace/node_modules/svelte/src/compiler/phases/3-transform/client/visitors/CallExpression.js:58` `$state.snapshot` becomes `$.snapshot`
- Docs: https://svelte.dev/docs/svelte/$state

A nested write on `$state.raw` changes the object and does not retrigger readers. Replacing the raw value does retrigger. A nested write on proxied `$state` retriggers. `$state.snapshot` returns a plain clone. Mutating the clone does not write the source.

## Implied, pruned from `.cfg`

## Invariants

TypeOK, DeepCleanSees, RawReplaceSees, RawMutateSilent, SnapFreshCopy.
