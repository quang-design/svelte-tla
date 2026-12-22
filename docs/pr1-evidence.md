# PR #1 evidence

Commands and outputs recorded on this branch. Rerun from the repo root.

## Pins

| Package | Version |
| --- | --- |
| node | >=22 (measured 22.24.0) |
| svelte | 5.59.2 |
| everystate | 0.4.13 |
| tla | 0.0.24 (secondary model check in tests) |
| pnpm | 10.33.4 |

## Commands

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm check:models
pnpm run ci
pnpm eval -- \
  --repo https://github.com/quang-design/quang.design \
  --repo https://github.com/quang-design/bluesky-client \
  --repo https://github.com/quang-design/how-to-pass-reactive-props-to-a-svelte-app \
  --repo /tmp/sorted.sh-missing
```

`pnpm ci` is reserved by pnpm. Use `pnpm run ci`.

Java may be present on the host. Model checks do not invoke it. `TLA_CHECKER` values that name `java`, `tlc`, or `tla2tools` throw.

## Model coverage

| Family | Invariants | Mutants |
| --- | --- | --- |
| state | CleanSeesValue, PendingMeansChange, FlushDrains, NanBump, BatchOnce | one find/replace each |
| derived | UnreadZero, CacheHit, RunBound, GlitchFree, SameGeneration | one find/replace each |
| effect | PreBeforeEffect, PreMatchesEffect, CleanupOrder, DestroyCleans, LiveCleans, OrderPreThenEffect, DepsFromLastRun, LastDepsValue | one find/replace each |
| untrack | IgnoredDoesNotSubscribe, CleanSeesLatest, FlushSeesIgnored, UnreadZero | one find/replace each |
| create-subscriber | StartOnTrack, NoStartUntilTrack, SharedStart, StopAfterLast, PendingStopIdle, UpdateDirties | one find/replace each |

Trace conformance drives `svelte@5.59.2` under `node --conditions=browser`, compiles rune modules with `compileModule({ generate: 'client' })`, and checks JSONL traces with everystate `conform`. Negative tests force a bad order or skipped flush and expect a non-ok verdict.

## Dev-only eval summary

Checkouts live under `evals/.cache/` (gitignored). No foreign source is committed.

| Repo | Files with runes | supported | unsupported | skipped |
| --- | --- | --- | --- | --- |
| quang-design/quang.design (5.59.2) | 19 | 8 | 11 | 0 |
| quang-design/bluesky-client (5.39.6) | 6 | 6 | 0 | 0 |
| quang-design/how-to-pass-reactive-props-to-a-svelte-app (5.40.1) | 1 | 0 | 1 | 0 |
| quang-design/sorted.sh (optional local) | — | — | — | local path missing |

### Findings

- No product bugs attributed in these repos. Eval classifies files. It does not `conform` whole apps.
- False positive fixed before this note: treating `$lib/` as Kit unsupported. `$lib` is an import alias. Kit unsupported now means `$app/` or `@sveltejs/kit`.
- Unsupported in scope for PR #1: `onMount`, DOM `document`/`window`/`mount`, attachments, `$app/*`, SSR hydrate, `$effect` bodies that `await`.
- `how-to` `src/main.js` uses `createSubscriber` plus `mount`/`document`. Classified `dom`. The create-subscriber model still covers the subscriber lifecycle in isolation.
- Gap: eval does not extract diamond/`flushSync` scenarios from apps. Harness scenarios cover those against the pinned runtime.

## Citations

- [kitten/react-tla](https://github.com/kitten/react-tla) / [@0no-co/react-tla](https://www.npmjs.com/package/@0no-co/react-tla)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts) / [tla](https://www.npmjs.com/package/tla)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [JoviDeCroock/graphql-tla](https://github.com/JoviDeCroock/graphql-tla)
- [Svelte 5 `$state`](https://svelte.dev/docs/svelte/$state), [`$derived`](https://svelte.dev/docs/svelte/$derived), [`$effect`](https://svelte.dev/docs/svelte/$effect), [`untrack`](https://svelte.dev/docs/svelte/untrack), [`createSubscriber`](https://svelte.dev/docs/svelte/svelte-reactivity#createSubscriber)

## Eval table (measured)


> svelte-tla@0.0.0 eval /workspace
> node evals/run.mjs -- --repo https://github.com/quang-design/quang.design --repo https://github.com/quang-design/bluesky-client --repo https://github.com/quang-design/how-to-pass-reactive-props-to-a-svelte-app --repo /tmp/sorted.sh-missing

| repo | file | class | features | notes |
| --- | --- | --- | --- | --- |
| quang.design | src/lib/components/layout/index-row.svelte | unsupported | $derived | kit |
| quang.design | src/lib/components/layout/shell.svelte | unsupported | $state, $derived | kit, dom |
| quang.design | src/lib/components/layout/status-bar.svelte | unsupported | $state, $derived | onMount |
| quang.design | src/lib/components/markdown/code-block.svelte | supported | $state, $derived, $effect | modeled runes; file also uses async/await outside modeled boundaries; $lib import alias only |
| quang.design | src/lib/components/markdown/design-image.svelte | unsupported | $derived | attachments |
| quang.design | src/lib/components/markdown/design-paragraph.svelte | supported | $derived | modeled runes; $lib import alias only |
| quang.design | src/lib/components/shared/seo-head.svelte | unsupported | $derived | kit |
| quang.design | src/lib/components/shared/subscribe.svelte | supported | $state | modeled runes; file also uses async/await outside modeled boundaries; $lib import alias only |
| quang.design | src/lib/components/ui/button/button.svelte | unsupported | $derived | kit |
| quang.design | src/lib/preview.svelte.ts | unsupported | $state | dom |
| quang.design | src/routes/+error.svelte | unsupported | $derived | kit |
| quang.design | src/routes/blog/+page.svelte | supported | $derived | modeled runes; $lib import alias only |
| quang.design | src/routes/design/+page.svelte | supported | $derived | modeled runes; $lib import alias only |
| quang.design | src/routes/design/[slug]/+page.svelte | unsupported | $derived | kit |
| quang.design | src/routes/engineer/microscopic/text-editor.svelte | unsupported | $state, $derived, untrack | dom |
| quang.design | src/routes/engineer/microscopic/zip-up-button.svelte | unsupported | $state, $derived | dom |
| quang.design | src/routes/engineer/minesweeper/Minesweeper.svelte | supported | $state, $derived | modeled runes; $lib import alias only |
| quang.design | src/routes/engineer/telescopic/+page.svelte | supported | $state | modeled runes; file also uses async/await outside modeled boundaries; $lib import alias only |
| quang.design | src/routes/engineer/telescopic/editable-text.svelte | supported | $state, $derived | modeled runes |
| bluesky-client | src/lib/components/comment.svelte | supported | $derived | modeled runes; $lib import alias only |
| bluesky-client | src/lib/components/nav-bar.svelte | supported | $state | modeled runes; $lib import alias only |
| bluesky-client | src/lib/components/post.svelte | supported | $derived | modeled runes; $lib import alias only |
| bluesky-client | src/lib/components/ui/carousel/carousel.svelte | supported | $state, $effect | modeled runes; $lib import alias only |
| bluesky-client | src/routes/+page.svelte | supported | $state, $derived, $effect | modeled runes; derived next to state writes; $lib import alias only |
| bluesky-client | src/routes/post/+page.svelte | supported | $derived | modeled runes; $lib import alias only |
| how-to-pass-reactive-props-to-a-svelte-app | src/main.js | unsupported | createSubscriber | dom |
| /tmp/sorted.sh-missing |  | skipped |  | local path missing |
