# Real-world verify triage for 0.2.1

This audit re-ran `svelte-tla verify` on nine public Svelte repos against `svelte@5.59.2` and `@sveltejs/kit@2.70.4` after two upgrades:

1. Automatic runtime confirmer for `effect-async-no-cancel`
2. Monorepo package resolution and safer shims so docs/components can mount instead of dying on missing stub exports

**Zero false `CONFIRMED_BUG`.** The single analyzer `CONFIRMED_BUG` was double-checked with the real compiled file and a late `getUserMedia` resolve.

## Commands

```sh
cd /workspace
bun --conditions=browser src/cli.ts verify --repo evals/.cache/<name> --json
bun --conditions=browser scripts/audit-020-repro.ts
```

## Before vs after (the previous 8 `NEEDS_RUNTIME_CHECK`)

| Finding | 0.2.0 | 0.2.1 | Why |
| --- | --- | --- | --- |
| runed `is-document-visible.svelte:11` effect-cycle | NEEDS (missing `IsDocumentVisible` stub) | FALSE_POSITIVE_RULED_OUT | Checkout `runed` package compiled from source; mount ran; no depth exceeded |
| bits-ui `agent-control-demo.svelte:100` cleanup | NEEDS (missing `Button`) | FALSE_POSITIVE_RULED_OUT | Checkout `bits-ui` compiled from source; live-ref cleanup ran |
| bits-ui `agent-overview-demo.svelte:123` cleanup | NEEDS | FALSE_POSITIVE_RULED_OUT | same |
| bits-ui `agent-safety-demo.svelte:116` cleanup | NEEDS | FALSE_POSITIVE_RULED_OUT | same |
| bits-ui `webmcp/+page@.svelte:338` effect-cycle | NEEDS | FALSE_POSITIVE_RULED_OUT | mounted; guarded cycle did not throw |
| bits-ui `is-using-keyboard.svelte.ts:17` cleanup | NEEDS | FALSE_POSITIVE_RULED_OUT | module executed; live-ref cleanup |
| mode-watcher `states.svelte.ts:37` derived-side-effect | NEEDS | NEEDS_RUNTIME_CHECK | Module executes with `svelte-toolbelt` `box` shim. Derived writes DOM (`classList`) intentionally and does **not** throw `state_unsafe_mutation`. Not a Svelte contract crash. |
| shadcn `live-waveform.svelte:204` effect-async-no-cancel | NEEDS (no confirmer) | CONFIRMED_BUG | Automatic confirmer: unmount before `getUserMedia` resolve → `stopCalls=0`, callbacks after unmount |

Settlement of those 8: **6 FALSE_POSITIVE_RULED_OUT**, **1 CONFIRMED_BUG**, **1 still NEEDS_RUNTIME_CHECK**.

## Precision table (analyzer verdicts after 0.2.1)

| repo | SHA | files scanned | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT | notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 97 | 2 | 0 | 0 | 2 | docs demo + interval cleanup executed |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 826 | 5 | 0 | 0 | 5 | docs + keyboard utility executed |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 26 | 1 | 0 | 1 | 0 | intentional derived DOM write |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 60 | 0 | 0 | 0 | 0 | no hazards |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 39 | 1 | 0 | 0 | 1 | carousel live-ref |
| how-to-pass-reactive-props-to-a-svelte-app | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 | teardown present |
| realworld | `df796708040f5200ec572b28ab7f88ecee5794dd` | 37 | 0 | 0 | 0 | 0 | Kit 2 + Svelte 5 |
| shadcn-svelte | `bca34ee5996de4a66df8be376961b09a1d95cdb2` | 2258 | 7 | 1 | 0 | 6 | live-waveform async leak confirmed |
| sveltekit-blog-starter | `6a1873dca5c2912d49ce38ff76242bed9b513b4c` | 40 | 0 | 0 | 0 | 0 | Kit 2 + Svelte 5 |

Totals: 16 findings, **1 CONFIRMED_BUG**, **1 NEEDS_RUNTIME_CHECK**, **14 FALSE_POSITIVE_RULED_OUT**.

## Confirmed bug (double-checked)

### shadcn-svelte `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`

SHA `bca34ee5996de4a66df8be376961b09a1d95cdb2`. Hazard `effect-async-no-cancel`.

Automatic confirmer mounts the real compiled component, defers `navigator.mediaDevices.getUserMedia`, unmounts, then resolves. Evidence:

```
runtime: .../live-waveform.svelte:204 async $effect continued after unmount
(stopCalls=0, streamDelivered=true, callbacksAfterUnmount=2, controlStopCalls=1)
```

Manual harness (`scripts/audit-020-repro.ts`) agrees:

- Resolve before unmount: `readyCalls: 1`, `stopCalls: 1`
- Resolve after unmount: `readyCalls: 1`, `stopCalls: 0`

Controls still hold: unguarded cycle throws `effect_update_depth_exceeded`; derived write throws `state_unsafe_mutation`; carousel live-ref cleanup `offCalls: 1`.

## Remaining NEEDS_RUNTIME_CHECK

**mode-watcher** `packages/mode-watcher/src/lib/states.svelte.ts:37` — `$derived.by` updates `document.documentElement` classes. The module executes. Svelte does not throw `state_unsafe_mutation` for that DOM write. Marking it `CONFIRMED_BUG` would invent a contract crash that did not happen, so it stays `NEEDS_RUNTIME_CHECK`.

## Bluesky carousel

`src/lib/components/ui/carousel/carousel.svelte:77` at `4ff6ebd…` remains `FALSE_POSITIVE_RULED_OUT` (live-ref `api.off`).

## Gaps

- Intentional `$derived` DOM writes are flagged statically and stay `NEEDS_RUNTIME_CHECK` when they do not throw.
- Fetch-only async effects without observable post-unmount leakage stay inconclusive.
- Foreign packages absent from a checkout still use named-export shims; shim failures never become `CONFIRMED_BUG`.

Raw output: [audit-findings.json](audit-findings.json).
