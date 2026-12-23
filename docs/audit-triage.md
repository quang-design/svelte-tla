# Real-world verify triage for 0.3.1

Expanded corpus unchanged: **18** public Svelte 5 / SvelteKit repos under gitignored `evals/repos/` (shallow clones). Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

## Commands

```sh
cd /workspace
bun --conditions=browser src/cli.ts verify --repo evals/repos/<name> --json
bun --conditions=browser scripts/audit-020-repro.ts
```

## 0.3.0 → 0.3.1 totals

| Metric | 0.3.0 | 0.3.1 |
| --- | ---: | ---: |
| files scanned | 8600 | 8600 |
| findings | 144 | 103 |
| CONFIRMED_BUG | 1 | 1 |
| NEEDS_RUNTIME_CHECK | 118 | 72 |
| FALSE_POSITIVE_RULED_OUT | 25 | 30 |

## Corpus table (0.3.1)

| repo | SHA | files scanned | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 826 | 5 | 0 | 0 | 5 |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 39 | 1 | 0 | 0 | 1 |
| formsnap | `cdb784f648d6e51ea53198b6e0c23db8d23a8ff0` | 31 | 0 | 0 | 0 | 0 |
| how-to-pass-reactive-props | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 |
| layerchart | `e01c0b0d97e3c932578b27dbb27eca27cc83f149` | 2003 | 28 | 0 | 21 | 7 |
| melt-ui-next | `e7ec99be6e989cc44a35800c1e3a8bed98a31fd3` | 88 | 2 | 0 | 1 | 1 |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 26 | 0 | 0 | 0 | 0 |
| paneforge | `14a6f7f104d106841316a03e4fa756b5e0f96001` | 30 | 0 | 0 | 0 | 0 |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 60 | 0 | 0 | 0 | 0 |
| realworld | `df796708040f5200ec572b28ab7f88ecee5794dd` | 37 | 0 | 0 | 0 | 0 |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 97 | 2 | 0 | 0 | 2 |
| shadcn-svelte | `bca34ee5996de4a66df8be376961b09a1d95cdb2` | 2258 | 7 | 1 | 0 | 6 |
| skeleton | `74aa89538258dfaa5285826695a1eb98e78e43ff` | 735 | 0 | 0 | 0 | 0 |
| svelte.dev | `5e1b24d58151dc1bf09baf77654974b2dea4ea8a` | 732 | 19 | 0 | 17 | 2 |
| sveltekit-blog-starter | `6a1873dca5c2912d49ce38ff76242bed9b513b4c` | 40 | 0 | 0 | 0 | 0 |
| sveltekit-superforms | `8b26bb2c561fce492d41b528d2519bbcee1770ad` | 492 | 0 | 0 | 0 | 0 |
| svelte-sonner | `443a14ad62f4baec6f2a6a3af21695300f6dc6c1` | 35 | 2 | 0 | 0 | 2 |
| threlte | `a1e0018730b88a93a64951bb84581f1f238a0c78` | 1069 | 37 | 0 | 33 | 4 |

## Repos that changed

| repo | 0.3.0 | 0.3.1 |
| --- | --- | --- |
| layerchart | NEEDS 54 / FP 3 | NEEDS 21 / FP 7 |
| melt-ui-next | NEEDS 3 / FP 1 | NEEDS 1 / FP 1 |
| mode-watcher | NEEDS 1 | 0 findings |
| svelte-sonner | NEEDS 1 / FP 1 | FP 2 |
| svelte.dev | NEEDS 19 / FP 1 | NEEDS 17 / FP 2 |
| threlte | NEEDS 40 / FP 5 | NEEDS 33 / FP 4 |

## Confirmed bug (unchanged, double-checked)

### shadcn-svelte `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`

SHA `bca34ee5996de4a66df8be376961b09a1d95cdb2`. Hazard `effect-async-no-cancel`.

Analyzer: late `getUserMedia` after unmount → `stopCalls=0`, `callbacksAfterUnmount=2`, control `stopCalls=1`.

Manual harness (`scripts/audit-020-repro.ts`): late resolve `stopCalls: 0`; early resolve `stopCalls: 1`.

## Improvements from this pass

- `$derived` static detection only flags `$state` / `$state.raw` / `$props` writes (`sources.js:149` `check_mutation`). Local array/typed-array mutations and DOM `classList`/`style` are not flagged. Runtime success without `state_unsafe_mutation` → `FALSE_POSITIVE_RULED_OUT`.
- Deep-Proxy default props retry when mount fails on missing prop access (`svelte-sonner` Toast/Toaster now execute).
- Chainable/constructible/iterable unknown-package stubs; lucide/phosphor named exports via Proxy rewrite.
- `createSubscriber` probe via compile-time `svelte/reactivity` rewrite so class fields with `#private` confirm without extracting the callback (`Persisted.svelte.ts` → FP with starts=1 stops=1).
- happy-dom shims: ResizeObserver, IntersectionObserver, matchMedia, WebGL `getContext`.

## Remaining NEEDS (72)

Mostly mount failures that need a real `<Canvas>`/`<WebGL>` parent, missing `?url` assets, or async effects without controllable `getUserMedia`/`fetch`:

| hazard | count |
| --- | ---: |
| effect-cleanup-stale-ref | 24 |
| effect-cycle | 20 |
| effect-async-no-cancel | 17 |
| kit-shared-module-state | 9 |
| module-ssr-leak | 2 |

Raw JSON: [audit-findings.json](audit-findings.json).
