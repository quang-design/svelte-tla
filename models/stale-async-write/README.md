# stale-async-write

Bounded model of **stale async completion over a concurrent user edit**.

Checked at `MaxN=1`, `MaxRuns=2`.

## Class

An async handler (`await` / `then`) writes shared `$state` after a user edit path (bind / contenteditable / `oninput` / edit callback) may have changed that state. Without a **generation token** or **editing gate** after the await, the late write clobbers the edit.

## Counterexample (unguarded resolve)

Mutating `ResolveGuarded` to always assign `value` and bump `stale` when `token /= gen \\/ editing` violates `NoStaleWrite`. Trace shape: `StartAsync` → `UserEdit` → unguarded resolve. A body that only checks `isLoading` before the request (not after await) still admits this interleaving.

## Detector

`stale-async-write`: async event / callback path writes `$state` after await/then; that state also has a user-edit write path; no post-await generation/editing/abort guard.

## Invariants

TypeOK, NoStaleWrite, OwnedResolve.
