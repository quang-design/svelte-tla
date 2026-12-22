# Real-world verify triage

This audit ran `svelte-tla verify` on six public Svelte repos and triaged every finding. No finding reproduced as a user-facing Svelte bug. The analyzer had been confirming bugs from unrelated snippets. Those precision faults are fixed in `src/verify/hazards.ts` and `src/verify/runtime.ts`.

## Commands

Clone each repo into gitignored `evals/.cache/`, record `git rev-parse HEAD`, then run:

```sh
cd /workspace
bun --conditions=browser src/cli.ts verify --repo evals/.cache/<name> --json
bun --conditions=browser src/cli.ts verify --repo evals/.cache/<name>
```

Standalone pattern repros used the same Svelte 5.59.2 client runtime as verify.

## Precision table

Counts below are from the analyzer after the precision fixes. `files scanned` is `discoverRepo` output.

| repo | SHA | files scanned | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT | VERIFIED_AT_BOUNDS | OUT_OF_SCOPE | notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 90 | 2 | 0 | 2 | 0 | 0 | 0 | cleanup in `.svelte.ts`; docs demo failed to mount |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 768 | 7 | 0 | 7 | 0 | 0 | 0 | docs stubs miss named exports; two untrack writes remain |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 21 | 1 | 0 | 1 | 0 | 0 | 0 | derived DOM write is intentional and did not throw |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 43 | 0 | 0 | 0 | 0 | 0 | 0 | no hazards |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 37 | 1 | 0 | 0 | 1 | 0 | 0 | carousel live-ref cleanup mounted and unmounted |
| how-to-pass-reactive-props-to-a-svelte-app | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 | 0 | 0 | `createSubscriber` returns teardown |

Totals after the fixes: 11 findings, 0 `CONFIRMED_BUG`, 10 `NEEDS_RUNTIME_CHECK`, 1 `FALSE_POSITIVE_RULED_OUT`.

Before the fixes the same six SHAs produced 16 findings and 10 `CONFIRMED_BUG` verdicts. Every one of those 10 confirmations used a synthetic snippet, not the audited file.

## Confirmed-bug precision

Among the 16 findings fully triaged, 10 carried `CONFIRMED_BUG` before the precision fixes. Zero of those 10 reproduced. The reproduced fraction is 0/10.

After the fixes the analyzer emitted 0 `CONFIRMED_BUG` verdicts on this sample. Honest triage still found 0 confirmed bugs.

A true cycle still throws. Mounting `$effect(() => { n = n + 1 })` threw `effect_update_depth_exceeded`. A true derived write still throws. Mounting `$derived.by(() => { n += 1; return n })` threw `state_unsafe_mutation`. Immediate `forEach` mutation inside derived also threw `state_unsafe_mutation`.

## Confirmed bugs

None. No audited file produced a standalone repro with observed behavior that diverged from Svelte 5.59.2.

## Bluesky carousel

`src/lib/components/ui/carousel/carousel.svelte:77` at `4ff6ebd2b9e7674a973720122e07473fa4237794` is not a confirmed bug.

The `$effect` cleanup reads live `carouselState` and calls `api.off`. Verify mounted and unmounted the file and returned `FALSE_POSITIVE_RULED_OUT`.

Standalone repro of the same live-ref cleanup:

```sh
cd /workspace
bun --conditions=browser /tmp/audit-repro.ts
```

Observed: cleanup ran once on unmount (`offCalls: 1`). Expected: teardown uses the current api. The finding stays ruled out.

## False positives ruled out

Each item below failed to reproduce the analyzer claim. File, line, and SHA identify the audited source.

### mode-watcher `packages/mode-watcher/src/lib/states.svelte.ts:37`

SHA `1eb14b4c519d179728dcf1c7352d97fad6f168b9`. Baseline verdict `CONFIRMED_BUG` with evidence `state_unsafe_mutation`. The file is `.svelte.ts`, so that evidence came from a synthetic derived write.

The derived does write the DOM through `classList.add` and `style.colorScheme`. A standalone copy of that pattern did not throw. Observed: reading the derived set `document.documentElement.className` to `dark`, then `light` after the mode changed. Expected for a crash claim: `state_unsafe_mutation`. The crash did not occur. Current verdict is `NEEDS_RUNTIME_CHECK`.

### runed `packages/runed/src/lib/utilities/element-size/element-size.svelte.ts:51`

SHA `78e78987bf4f83691f6f8a0808dfe4260a8d6f09`. Baseline `CONFIRMED_BUG` from the synthetic derived snippet. The detector had walked the `ResizeObserver` callback, where `#size` is written later. A derived that only returns a deferred callback left `$state` unchanged (`0:function`). After the detector stopped walking deferred callbacks, this finding disappeared.

### runed `sites/docs/src/lib/components/demos/is-document-visible.svelte:11`

SHA `78e78987bf4f83691f6f8a0808dfe4260a8d6f09`. Baseline `CONFIRMED_BUG` claimed `effect_update_depth_exceeded`. Mounting the file failed because the harness stubbed `runed` without `IsDocumentVisible`. The old confirmer then ran the synthetic cycle.

Standalone repro of the same read/write pattern did not throw. Observed: `0:true`, then `0:false` after hide, then `1:true` after show. Expected for a cycle bug: `effect_update_depth_exceeded`. Current verdict is `NEEDS_RUNTIME_CHECK` because the docs file still cannot mount.

### runed `packages/runed/src/lib/utilities/use-interval/use-interval.svelte.ts:109`

SHA `78e78987bf4f83691f6f8a0808dfe4260a8d6f09`. `$effect(() => pause)` returns `pause` as cleanup. `pause` reads live `intervalId`. Standalone repro: interval started, destroy set `intervalId` to `null`. That is live-ref teardown, not a stale snapshot. Verdict remains `NEEDS_RUNTIME_CHECK` because the module is not a component.

### bits-ui `docs/src/routes/(docs)/sink/webmcp/+page@.svelte:338`

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`. Baseline `CONFIRMED_BUG` claimed a depth error. Mount failed on missing `Accordion` from the bits-ui stub. The effect writes `stepStates` only when `stepStates.length !== count`. Standalone guarded repro rendered `2` and did not throw.

### bits-ui calendar, range-calendar, and floating-layer derived hits

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`.

- `packages/bits-ui/src/lib/bits/calendar/calendar.svelte.ts:1040`
- `packages/bits-ui/src/lib/bits/calendar/calendar.svelte.ts:1141`
- `packages/bits-ui/src/lib/bits/range-calendar/range-calendar.svelte.ts:203`
- `packages/bits-ui/src/lib/bits/utilities/floating-layer/use-floating-layer.svelte.ts:129`

All four were baseline `CONFIRMED_BUG` from the synthetic derived snippet. Calendar deriveds call `placeholder.set(...)` and `months.push(...)` on a local array. A value-returning `set` left the original object unchanged (`original: 1`, `sameRef: false`). Range-calendar calls `start.add(...)` as an argument, which returns a new date. Floating-layer writes `#availableWidth` inside the deferred `size.apply` callback. After the detector ignored local builders, value-returning `set`/`add`, and deferred callbacks, these four findings disappeared.

### bits-ui `packages/bits-ui/src/lib/bits/navigation-menu/navigation-menu.svelte.ts:889`

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`. Baseline `CONFIRMED_BUG` from the synthetic snippet. The derived writes `prevMotionAttribute` inside `untrack`. Svelte skips `state_unsafe_mutation` while `untrack` is active. Standalone untrack write did not throw. Observed: derived completed and `currentThumbIdx` became `2` in the slider analogue. Current verdict is `NEEDS_RUNTIME_CHECK`.

### bits-ui `packages/bits-ui/src/lib/bits/slider/slider.svelte.ts:723`

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`. Same untrack write pattern as navigation-menu, inside `Array.from`. Standalone repro did not throw. Current verdict is `NEEDS_RUNTIME_CHECK`.

### bits-ui cleanup findings

SHA `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a`.

- `docs/src/lib/components/agent-control-demo.svelte:100`
- `docs/src/lib/components/agent-overview-demo.svelte:123`
- `docs/src/lib/components/agent-safety-demo.svelte:116`
- `packages/bits-ui/src/lib/bits/utilities/is-using-keyboard/is-using-keyboard.svelte.ts:17`

These cleanups increment a live token, abort live work, or reset live keyboard state. Standalone repros ran the cleanup on destroy (`runToken` 0 to 1, keyboard refs back to 0). Docs mounts failed on missing `Button`. None of these cleanups reproduced a stale-ref bug.

## Analyzer precision fixes

The baseline confirmer treated a failed user mount as proof of a synthetic bug. Cycle and derived confirmation now inspect the user file only. A failed mount stays `NEEDS_RUNTIME_CHECK`. A successful cycle mount without `effect_update_depth_exceeded` is `FALSE_POSITIVE_RULED_OUT`.

The derived detector now ignores three proven noise sources:

- mutations inside deferred callbacks
- local array builders such as `push` and `reverse`
- `set` or `add` calls whose return value is consumed

It still flags DOM writes, immediate helper calls, `Array.from` callbacks, and `forEach` mutation.

Derived confirmation now mounts in a fresh process. Mounting a legacy component sets Svelte `legacy_mode_flag`, after which an in-process derived write no longer throws. The isolated mount restored `CONFIRMED_BUG` for the fixture after that pollution.

Fixture coverage lives in `tests/verify.test.ts`. `bun run ci` passed after these changes.

## Gaps

- The compile harness stubs `bits-ui` and `runed` without the named exports those docs files import, so several `.svelte` findings cannot be mounted.
- `.svelte.ts` modules are not mounted, so cleanup and derived checks there stay `NEEDS_RUNTIME_CHECK`.
- `$effect` that reads and writes the same `$state` is still flagged even when a length or transition guard stops the loop.
- `untrack` writes inside `$derived` are still flagged. Svelte allows those writes, and this audit did not reproduce a user-facing failure.
- `derivedTheme` in mode-watcher writes `data-theme` through `setAttribute`. The detector does not treat `setAttribute` as a mutating method, so that derived is unflagged.
- quang.design `code-block.svelte` cancels async highlight work with `cancelled`. Verify did not flag it, which matches the cancel-guard rule.

Raw analyzer output is in `docs/audit-findings.json`.
