# attach

Bounded model of `{@attach}` (and the shared lifecycle-async contract for `$effect` / `onMount`).

Checked at `MaxN=1`, `MaxRuns=2`.

## svelte@5.59.2

- `svelte/src/attachments/index.js:30` `createAttachmentKey`
- `svelte/src/internal/client/dom/elements/attachments.js:12` `attach`
- `svelte/src/internal/client/dom/elements/attachments.js:19` attachment factory runs in `managed`
- `svelte/src/internal/client/dom/elements/attachments.js:28` the attachment body runs in an `effect`
- Docs: https://svelte.dev/docs/svelte/@attach and https://svelte.dev/docs/svelte/$effect

## Helper hop

`CallHelper` then `StartAsyncViaHelper` models async work that never appears in the attachment AST itself (observer callback → sibling `play()` → `Promise.then` → `setTimeout`). A body-only syntax scan misses that path; the model does not.

## Weak cleanup counterexample

Mutating `Unmount` so it leaves `cancelled = FALSE` while `inflight` (timer/observer disconnect only) lets `ResolveAsync` bump `late` after destroy. That violates `NoLateAfterDestroy` / `UnmountCancelsInflight`. Detector rule: promise async via helpers needs a dispose gate written in cleanup and read in the continuation, not only `clearTimeout` / `disconnect`.

## Invariants

TypeOK, CleanSeesN, LiveCleans, DestroyCleans, NoLateAfterDestroy, UnmountCancelsInflight.
