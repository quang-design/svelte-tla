# kit-navigate

Bounded model of `goto`, `beforeNavigate` cancel, the async `cancel()` trap, `afterNavigate`, and `$app/state` `navigating`.

Checked at `MaxN=1`, `MaxRuns=2`.

## @sveltejs/kit@2.70.4

- `src/runtime/client/client.js:2330` `goto`
- `src/runtime/client/client.js:2276` `beforeNavigate`
- `src/runtime/client/client.js:2259` `afterNavigate`
- `src/runtime/client/client.js:1677` `cancel()` sets `should_block`
- `src/runtime/client/client.js:1687` `before_navigate_callbacks.forEach` does not await
- `src/runtime/client/client.js:2044` `after_navigate_callbacks` run after a completed navigation
- `src/runtime/client/state.svelte.js:44` `navigating.current`
- `src/runtime/app/state/index.js:50` `$app/state` `page`

Official docs: [`$app/navigation`](https://svelte.dev/docs/kit/$app-navigation), [`$app/state`](https://svelte.dev/docs/kit/$app-state).

Synchronous `cancel()` keeps the current URL. `beforeNavigate` callbacks run with `forEach` and are not awaited, so `cancel()` after an `await` is too late. `afterNavigate` runs only after a completed navigation. `navigating` is true exactly while a navigation is pending.

## Invariants

TypeOK, CancelKeepsUrl, AfterOnSuccess, NavigatingIffPending, BeforeOnGoto, AsyncLateNotCancelled, CompleteMovesUrl.
