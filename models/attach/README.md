# attach

Bounded model of `{@attach}` and `createAttachmentKey`.

Checked at `MaxN=1`, `MaxRuns=2`.

## svelte@5.59.2

- `svelte/src/attachments/index.js:30` `createAttachmentKey`
- `svelte/src/internal/client/dom/elements/attachments.js:12` `attach`
- `svelte/src/internal/client/dom/elements/attachments.js:19` attachment factory runs in `managed`
- `svelte/src/internal/client/dom/elements/attachments.js:28` the attachment body runs in an `effect`
- `svelte/src/internal/client/index.js:1` `createAttachmentKey` as `attachment`
- Docs: https://svelte.dev/docs/svelte/@attach and https://svelte.dev/docs/svelte/svelte-attachments

An attachment runs when the element mounts (inside an effect). A reactive read inside the attachment reruns it after cleanup. Unmount runs the last cleanup. Async work (`fetch`, timers, animation frames, promises) started in the attachment must cancel or gate on that cleanup; otherwise a late continuation can run after teardown (`NoLateAfterDestroy`).

## Implied, pruned from `.cfg`

- `MountRunsOnce` follows from `LiveCleans` and `CleanSeesN`.

## Invariants

TypeOK, CleanSeesN, LiveCleans, DestroyCleans, NoLateAfterDestroy, UnmountCancelsInflight.
