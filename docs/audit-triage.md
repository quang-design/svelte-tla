# Real-world verify triage for 0.2.0

This audit ran `svelte-tla verify` on nine public Svelte repos and triaged every finding against `svelte@5.59.2` and `@sveltejs/kit@2.70.4`. The analyzer emitted 0 `CONFIRMED_BUG` verdicts. Honest triage confirmed one user-facing bug in shadcn-svelte `live-waveform.svelte`. The other findings did not reproduce as Svelte runtime bugs.

`0.2.0` added Kit route discovery, `.svelte.ts` execution, and five new hazard kinds. The first pass over these SHAs produced 48 findings. Most of those hits were detector noise. Precision fixes landed in `src/verify/hazards.ts` and `src/eval/compile-repo.ts`.

## Commands

Clone each repo into gitignored `evals/.cache/`, record `git rev-parse HEAD`, then run:

```sh
cd /workspace
bun --conditions=browser src/cli.ts verify --repo evals/.cache/<name> --json
bun --conditions=browser src/cli.ts verify --repo evals/.cache/<name>
```

Runtime repros used the same Svelte 5.59.2 client runtime as verify.

```sh
bun --conditions=browser scripts/audit-020-repro.ts
```

## Precision table

Counts below are analyzer verdicts after the precision fixes. `files scanned` is `discoverRepo` output.

| repo | SHA | files scanned | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT | VERIFIED_AT_BOUNDS | OUT_OF_SCOPE | notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 97 | 2 | 0 | 1 | 1 | 0 | 0 | interval cleanup executed; docs demo failed to mount |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 826 | 5 | 0 | 5 | 0 | 0 | 0 | docs stubs miss named exports |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 26 | 1 | 0 | 1 | 0 | 0 | 0 | derived DOM write did not throw |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 60 | 0 | 0 | 0 | 0 | 0 | 0 | no hazards |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 39 | 1 | 0 | 0 | 1 | 0 | 0 | carousel live-ref cleanup mounted and unmounted |
| how-to-pass-reactive-props-to-a-svelte-app | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 | 0 | 0 | `createSubscriber` returns teardown |
| realworld | `df796708040f5200ec572b28ab7f88ecee5794dd` | 37 | 0 | 0 | 0 | 0 | 0 | 0 | Kit 2 + Svelte 5 app |
| shadcn-svelte | `bca34ee5996de4a66df8be376961b09a1d95cdb2` | 2258 | 7 | 0 | 1 | 6 | 0 | 0 | live-waveform async race reproduced |
| sveltekit-blog-starter | `6a1873dca5c2912d49ce38ff76242bed9b513b4c` | 40 | 0 | 0 | 0 | 0 | 0 | 0 | Kit 2 + Svelte 5 app |

Totals after the fixes: 16 findings, 0 analyzer `CONFIRMED_BUG`, 8 `NEEDS_RUNTIME_CHECK`, 8 `FALSE_POSITIVE_RULED_OUT`.

The first 0.2.0 pass produced 48 findings and still 0 analyzer `CONFIRMED_BUG` verdicts. 32 of those 48 hits were noise from Kit load, derived, `$props` types, and module-state detectors.

`themesberg/flowbite-svelte` was skipped because the GitHub repository is about 105 MB. `sveltejs/learn.svelte.dev` was skipped because it still depends on Svelte 4.

## Confirmed-bug precision

The analyzer emitted 0 `CONFIRMED_BUG` verdicts on this sample, both before and after the precision fixes. A synthetic snippet never confirmed a finding.

A true cycle still throws. Mounting `$effect(() => { n = n + 1 })` threw `effect_update_depth_exceeded`. A true derived write still throws. Reading `$derived.by(() => { n += 1; return n })` threw `state_unsafe_mutation`.

## Confirmed bugs

One honest confirmed bug. The analyzer left it `NEEDS_RUNTIME_CHECK` because `effect-async-no-cancel` has no confirmer.

### shadcn-svelte `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`

SHA `bca34ee5996de4a66df8be376961b09a1d95cdb2`. The `$effect` starts `setupMicrophone()`, which awaits `navigator.mediaDevices.getUserMedia`. Cleanup stops `stream` tracks only when `stream` is already set. There is no cancel flag.

Mount the audited file, delay `getUserMedia`, then unmount before the promise resolves:

```sh
cd /workspace
bun --conditions=browser scripts/audit-020-repro.ts
```

Observed when the stream resolved before unmount: `readyCalls: 1`, `stopCalls: 1`. Observed when the stream resolved after unmount: `readyCalls: 1`, `stopCalls: 0`. The late stream stayed live, and `onStreamReady` still ran. Expected cleanup: every acquired track stops. This is a confirmed bug in the audited file.

## Bluesky carousel

`src/lib/components/ui/carousel/carousel.svelte:77` at `4ff6ebd2b9e7674a973720122e07473fa4237794` is not a confirmed bug.

The `$effect` cleanup reads live `carouselState` and calls `api.off`. Verify mounted and unmounted the file and returned `FALSE_POSITIVE_RULED_OUT`.

Standalone repro of the same live-ref cleanup:

```sh
cd /workspace
bun --conditions=browser scripts/audit-020-repro.ts
```

Observed: cleanup ran once on unmount (`offCalls: 1`). Expected: teardown uses the current api. The finding stays ruled out.

## False positives ruled out

Each item below failed to reproduce the analyzer claim. File, line, and SHA identify the audited source.

### runed `packages/runed/src/lib/utilities/use-interval/use-interval.svelte.ts:109`

SHA `78e78987bf4f83691f6f8a0808dfe4260a8d6f09`. `$effect(() => pause)` returns `pause` as cleanup. `pause` reads live `intervalId`. Verify executed the module and returned `FALSE_POSITIVE_RULED_OUT`.

### runed `sites/docs/src/lib/components/demos/is-document-visible.svelte:11`

SHA `78e78987bf4f83691f6f8a0808dfe4260a8d6f09`. The effect writes `last` after reading `visible.current`. An AST extract of that effect mounted and rendered `0:false`. It did not throw `effect_update_depth_exceeded`. The docs file itself still cannot mount because the harness stub omits `IsDocumentVisible`. Current verdict is `NEEDS_RUNTIME_CHECK`.

### bits-ui cleanup findings

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`.

- `docs/src/lib/components/agent-control-demo.svelte:100`
- `docs/src/lib/components/agent-overview-demo.svelte:123`
- `docs/src/lib/components/agent-safety-demo.svelte:116`
- `packages/bits-ui/src/lib/bits/utilities/is-using-keyboard/is-using-keyboard.svelte.ts:17`

These cleanups increment a live token, abort live work, or reset live keyboard state. AST extracts of the three docs cleanups ran on unmount (`abort` 1, `ring` 1). Docs mounts failed on missing `Button`. The keyboard module failed on missing `executeCallbacks`. None of these cleanups reproduced a stale-ref bug.

### bits-ui `docs/src/routes/(docs)/sink/webmcp/+page@.svelte:338`

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`. The effect writes `stepStates` only when `stepStates.length !== count`. An AST extract rendered `2` and did not throw. The docs file failed to mount on missing `Button`.

### mode-watcher `packages/mode-watcher/src/lib/states.svelte.ts:37`

SHA `1eb14b4c519d179728dcf1c7352d97fad6f168b9`. The derived writes the DOM through `classList.add` and `style.colorScheme`. An AST extract of that derived did not throw. Observed: `document.documentElement.className` became `dark`, and `colorScheme` became `dark`. Expected for a crash claim: `state_unsafe_mutation`. Current verdict is `NEEDS_RUNTIME_CHECK` because the module import of `box` from `svelte-toolbelt` failed.

### shadcn-svelte live-ref cleanups

SHA `bca34ee5996de4a66df8be376961b09a1d95cdb2`.

- `docs/src/lib/registry/examples/create/elevenlabs/bar-visualizer.svelte:86`
- `docs/src/lib/registry/examples/create/elevenlabs/bar-visualizer.svelte:144`
- `docs/src/lib/registry/examples/create/elevenlabs/bar-visualizer.svelte:185`
- `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:101`
- `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`
- `docs/src/lib/registry/ui/carousel/carousel.svelte:78`

Verify mounted each file. Each cleanup reads a live animation id, stream, or carousel api. Verdict `FALSE_POSITIVE_RULED_OUT`. The line 204 effect still has the separate async cancel bug above.

## Analyzer precision fixes

`$props` binding collection walked type annotations, so a type field named `value` made a local `value = ...` look like an outer write. Collection now keeps pattern binding names only.

The derived detector treated every local identifier as a safe mutation receiver. A local alias of `document.documentElement` then hid `classList.add`. Safe receivers are now builder locals, reduce accumulators, and temporary arrays.

`$derived(file.target.split(".").pop())`, `filter().sort()`, local object builders, and local `SvelteSet.add` are no longer flagged.

`kit-stale-load` no longer flags every async `load` that omits `fetch`, `url`, `params`, or `route`. It flags module cache reads and writes only. Redirect-only loads and prerendered content loads dropped out.

`module-ssr-leak` now ignores writes inside functions and class methods. A `.svelte.ts` setter is shared client state, not a render-time SSR leak. The instance-script leak fixture still confirms.

Cleanup classification now treats a snapshot as stale only when the cleanup reads the snapshot binding. An unrelated `const bands = barCount` no longer marks a live animation-id cleanup as a snapshot.

The compile harness resolves `$lib` and `#lib` from the nearest `src/lib`, and it stubs `$types`. That let shadcn-svelte carousel and visualizer files mount.

Fixture coverage lives in `tests/verify.test.ts`. `bun run ci` is the regression gate.

## Gaps

- The compile harness still stubs `bits-ui` and `runed` without the named exports those docs files import, so several `.svelte` findings cannot be mounted.
- `effect-async-no-cancel` stays `NEEDS_RUNTIME_CHECK` even after a manual repro.
- `$effect` that reads and writes the same `$state` is still flagged when a length guard stops the loop.
- `derivedTheme` in mode-watcher writes `data-theme` through `setAttribute`. The detector does not treat `setAttribute` as a mutating method, so that derived is unflagged.
- quang.design `code-block.svelte` cancels async highlight work with `cancelled`. Verify did not flag it, which matches the cancel-guard rule.

Raw analyzer output is in `docs/audit-findings.json`.
