# attach

Bounded model of `{@attach}` and `createAttachmentKey`.

Checked at `MaxN=1`, `MaxRuns=2`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/attachments/index.js:30` `createAttachmentKey`
- `/workspace/node_modules/svelte/src/internal/client/dom/elements/attachments.js:12` `attach`
- `/workspace/node_modules/svelte/src/internal/client/dom/elements/attachments.js:19` attachment factory runs in `managed`
- `/workspace/node_modules/svelte/src/internal/client/dom/elements/attachments.js:28` the attachment body runs in an `effect`
- `/workspace/node_modules/svelte/src/internal/client/index.js:1` `createAttachmentKey` as `attachment`
- Docs: https://svelte.dev/docs/svelte/@attach and https://svelte.dev/docs/svelte/svelte-attachments

An attachment runs when the element mounts. A reactive read inside the attachment reruns it after cleanup. Unmount runs the last cleanup. `createAttachmentKey` uses the same attach path when the key is spread onto an element.

## Implied, pruned from `.cfg`

- `MountRunsOnce` follows from `LiveCleans` and `CleanSeesN`.

## Invariants

TypeOK, CleanSeesN, LiveCleans, DestroyCleans.
