# Public verify audit (0.8.0)

`attach-async-no-cancel` walks same-file helpers / observer callbacks (Attach model `CallHelper` → `StartAsyncViaHelper`). `onmount-async-no-cancel` shares that rule. `stale-async-write` flags late async writes over editable `$state` without a generation/editing gate (model `stale-async-write` / `NoStaleWrite`).

Pinned runtimes: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

`svelte-tla verify --repo` was run against official `sveltejs/*` checkouts and popular Svelte 5 ecosystem repos (gitignored local clones under `evals/repos/`). Verdicts: `CONFIRMED_BUG` only after runtime confirmation plus a manual check that the hit is not an intentional fixture.

## Summary

| Corpus | Confirmed | Notes |
| --- | ---: | --- |
| Official `sveltejs/*` | 0 | Many NEEDS under svelte/kit are intentional fixtures |
| Popular Svelte 5 apps/libs | 1 | live-waveform `effect-async-no-cancel` (prior) |

## Confirmed bug (prior sweep)

- **huntabyte/shadcn-svelte** live-waveform async `$effect` without cancel — `effect-async-no-cancel`

No other runtime-confirmed app bugs in the public sweep. Class vocabulary: [reframe-async-classes.md](reframe-async-classes.md).
