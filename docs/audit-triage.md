# Real-world verify triage for 0.4.0

Expanded corpus unchanged: **18** public Svelte 5 / SvelteKit repos under gitignored `evals/repos/` (shallow clones). Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

## Commands

```sh
cd /workspace
bun --conditions=browser src/cli.ts verify --repo evals/repos/<name> --json
bun --conditions=browser scripts/audit-020-repro.ts
```

## 0.3.1 → 0.4.0 totals

| Metric | 0.3.1 | 0.4.0 |
| --- | ---: | ---: |
| files scanned | 8600 | 8600 |
| findings | 103 | 88 |
| CONFIRMED_BUG | 1 | 1 |
| NEEDS_RUNTIME_CHECK | 72 | 7 |
| FALSE_POSITIVE_RULED_OUT | 30 | 80 |

## NEEDS by hazard (0.3.1 → 0.4.0)

| hazard | 0.3.1 | 0.4.0 |
| --- | ---: | ---: |
| effect-cleanup-stale-ref | 24 | 6 |
| effect-cycle | 20 | 0 |
| effect-async-no-cancel | 17 | 1 |
| kit-shared-module-state | 9 | 0 |
| module-ssr-leak | 2 | 0 |

## Corpus table (0.4.0)

| repo | SHA | files scanned | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 826 | 3 | 0 | 1 | 2 |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 39 | 1 | 0 | 0 | 1 |
| formsnap | `cdb784f648d6e51ea53198b6e0c23db8d23a8ff0` | 31 | 0 | 0 | 0 | 0 |
| how-to-pass-reactive-props | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 |
| layerchart | `e01c0b0d97e3c932578b27dbb27eca27cc83f149` | 2003 | 17 | 0 | 0 | 17 |
| melt-ui-next | `e7ec99be6e989cc44a35800c1e3a8bed98a31fd3` | 88 | 2 | 0 | 0 | 2 |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 26 | 0 | 0 | 0 | 0 |
| paneforge | `14a6f7f104d106841316a03e4fa756b5e0f96001` | 30 | 0 | 0 | 0 | 0 |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 60 | 0 | 0 | 0 | 0 |
| realworld | `df796708040f5200ec572b28ab7f88ecee5794dd` | 37 | 0 | 0 | 0 | 0 |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 97 | 2 | 0 | 0 | 2 |
| shadcn-svelte | `bca34ee5996de4a66df8be376961b09a1d95cdb2` | 2258 | 7 | 1 | 1 | 5 |
| skeleton | `74aa89538258dfaa5285826695a1eb98e78e43ff` | 735 | 0 | 0 | 0 | 0 |
| svelte.dev | `5e1b24d58151dc1bf09baf77654974b2dea4ea8a` | 732 | 17 | 0 | 3 | 14 |
| sveltekit-blog-starter | `6a1873dca5c2912d49ce38ff76242bed9b513b4c` | 40 | 0 | 0 | 0 | 0 |
| sveltekit-superforms | `8b26bb2c561fce492d41b528d2519bbcee1770ad` | 492 | 0 | 0 | 0 | 0 |
| svelte-sonner | `443a14ad62f4baec6f2a6a3af21695300f6dc6c1` | 35 | 1 | 0 | 0 | 1 |
| threlte | `a1e0018730b88a93a64951bb84581f1f238a0c78` | 1069 | 38 | 0 | 2 | 36 |

## Confirmed bug (unchanged, double-checked)

### shadcn-svelte `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`

SHA `bca34ee5996de4a66df8be376961b09a1d95cdb2`. Hazard `effect-async-no-cancel`.

Analyzer: late `getUserMedia` after unmount → `stopCalls=0`, `callbacksAfterUnmount=2`, control `stopCalls=1`.

Manual harness (`scripts/audit-020-repro.ts`): late resolve `stopCalls: 0`; early resolve `stopCalls: 1`.

Contract: async `$effect` work continuing after destroy (same cleanup-after-await family as `svelte/src/index-client.js:101`).

## Remaining NEEDS (7) — undecidable without fuller app runtime

| repo | hazard | why undecidable |
| --- | --- | --- |
| bits-ui | effect-cleanup-stale-ref | `use-toc.svelte.ts` execute path calls undefined callback from incomplete toc harness |
| shadcn-svelte | effect-cleanup-stale-ref | docs-toc pulls `packages/cli` icon graph that fails to build under isolated emit |
| svelte.dev | effect-async-no-cancel | Hacker News `List.svelte` mounts and hits fetch; late-resolve outcome inconclusive without full list UI |
| svelte.dev | effect-cleanup-stale-ref ×2 | REPL Editor/AstView need site-kit codemirror `./types` and hit parse edges in foreign tutorial assets |
| threlte | effect-cleanup-stale-ref | RadialGradientTexture requires a real parent texture context (null after shim); XR Scene needs `#lib` package import map |

## Improvements from this pass

- Vite `?url`/`?raw` asset query stubs; JSON emit without rewrite of string contents
- Server `svelte` entry for SSR emit (`index-server.js`) so `createContext`/`hasContext` work under `render()`
- `getContext` shim + `fallbackContextMap` for Canvas/parent context mounts
- Collection/store methods on deep stubs (`add`/`subscribe`/thenable apply results); zod chain stub; `$app/server` remote fallback data
- Static: cancel tokens must be effect-locals; guarded/idempotent `$effect` clears; cleanup only flags reactive or reassigned lets
- Confirmer: shared-state / SSR / cleanup / no-intercept async promote to FP when executable and no leak observed

Raw JSON: [audit-findings.json](audit-findings.json).
