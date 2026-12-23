# Reframe: two async hazard classes for `verify`

Operator ask: catch two site bugs with `svelte-tla verify`, not one-off page rules.

Those asks name two different problems. Sign that tells them apart: whether the late work is illegal because the **lifecycle was torn down**, or because a **concurrent user edit revoked write ownership**.

## Chosen classes

### 1. Lifecycle async after teardown (with helper hops)

**Terms that change the build**

1. **Teardown / cleanup** — Function returned from `$effect`, `{@attach}`, or `onMount` that runs before re-run and on destroy ([`$effect`](https://svelte.dev/docs/svelte/$effect), [`{@attach}`](https://svelte.dev/docs/svelte/@attach)). Ask: “Did cleanup run before the promise settled?”
2. **Logical cancellation** — Continuation checks a dispose gate and no-ops; the promise may still finish ([generation-guarded async](https://pycolors.io/blog/prevent-stale-async-validation-react-forms)). Ask: “Is there a gate the continuation reads?”
3. **Physical cancellation** — `AbortController` / `clearTimeout` / `disconnect` stop work or drop listeners. Ask: “Did cleanup abort transport or only clear a timer?”
4. **Helper hop / call-graph reachability** — Async operators appear only in a callee, observer callback, or `then` chain, not in the lifecycle body AST. Ask: “Walk same-file callees before deciding there is no async.”
5. **Use-after-teardown** — Mutation or timer re-arm after destroy. Ask: “Can `ResolveAsync` bump `late` while `~mounted`?”
6. **Weak cleanup** — Disconnect/clear without setting a dispose gate. Model mutant: `Unmount` leaves `cancelled = FALSE`.
7. **Effect / attachment / mount as one family** — Same contract; three detector sites. Ask: “Apply the Attach model rule to `$effect` and `onMount`.”
8. **Counterexample-guided detection** — Detector rules come from TLA+ violations, not from one UI page.

**Neighbors:** React `useEffect` cleanup + ignore flags; OS use-after-free; Kit load tokens (`nav_token !== token`).

**Model:** `models/attach` — `CallHelper` → `StartAsyncViaHelper` → weak `Unmount` → `ResolveAsync` violates `UnmountCancelsInflight` / `NoLateAfterDestroy`.

**Detectors:** `attach-async-no-cancel`, `effect-async-no-cancel`, `onmount-async-no-cancel` (shared callee walk + dispose-gate guard).

### 2. Stale async write over a concurrent edit

**Terms**

1. **Stale completion** — Response for an older attempt arrives after a newer edit.
2. **Generation / request token** — Monotonic id captured before `await`; compared after ([PyColors generation ownership](https://pycolors.io/blog/prevent-stale-async-validation-react-forms)).
3. **Editing gate** — Boolean that blocks writes while the user owns the field.
4. **Ownership** — Who may write shared `$state` after an async handoff.
5. **Logical vs physical cancel** — Token check vs `AbortSignal` (complementary).
6. **Editable surface** — `bind:`, contenteditable, or `onTextChange` / `oninput` writers.
7. **Interleaving** — `StartAsync` → `UserEdit` → unguarded resolve.

**Neighbors:** Kit stale load tokens; search-as-you-type races; form async validation.

**Model:** `models/stale-async-write` — unguarded resolve after `UserEdit` violates `NoStaleWrite`. Trace: `StartAsync` → `UserEdit` → write.

**Detector:** `stale-async-write`.

## Still out of reach for automatic detection

- Cross-file edit ownership when the only writer is a child component prop callback with no name hint and no `bind:` in the parent.
- Async work only in a dynamic `import()` / external package with no local callee.
- Intentional last-write-wins UIs that truly want late clobbers (will need an ignore comment or stay `FALSE_POSITIVE` after confirm).
- Full dataflow through stores and context without local `$state` names.

## Rewritten goal

`svelte-tla verify` is a soundy checker for (1) **lifecycle async after teardown**, including helper/observer hops on `{@attach}`, `$effect`, and `onMount`, and (2) **stale async writes over concurrent edits**, derived from TLA+ counterexamples in `attach` and `stale-async-write`, with runtime confirmation and 0 false `CONFIRMED_BUG`.
