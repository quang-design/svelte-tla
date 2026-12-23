# Real-world verify triage for 0.3.0

Expanded corpus: **18** public Svelte 5 / SvelteKit repos under gitignored `evals/repos/` (shallow clones). Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

## Commands

```sh
cd /workspace
bun --conditions=browser src/cli.ts verify --repo evals/repos/<name> --json
bun --conditions=browser scripts/audit-020-repro.ts
```

## Corpus table

| repo | SHA | files scanned | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| bits-ui | `b742f2b843bbef6a1c5ce7200efbb85d7e0e363a` | 826 | 5 | 0 | 0 | 5 |
| bluesky-client | `4ff6ebd2b9e7674a973720122e07473fa4237794` | 39 | 1 | 0 | 0 | 1 |
| formsnap | `cdb784f648d6e51ea53198b6e0c23db8d23a8ff0` | 31 | 0 | 0 | 0 | 0 |
| how-to-pass-reactive-props | `ae951d3ebb8b3449a48738f522bc0c6b0590d7d8` | 2 | 0 | 0 | 0 | 0 |
| layerchart | `e01c0b0d97e3c932578b27dbb27eca27cc83f149` | 2003 | 57 | 0 | 54 | 3 |
| melt-ui-next | `e7ec99be6e989cc44a35800c1e3a8bed98a31fd3` | 88 | 4 | 0 | 3 | 1 |
| mode-watcher | `1eb14b4c519d179728dcf1c7352d97fad6f168b9` | 26 | 1 | 0 | 1 | 0 |
| paneforge | `14a6f7f104d106841316a03e4fa756b5e0f96001` | 30 | 0 | 0 | 0 | 0 |
| quang.design | `341e49de667550e91da0bf4e82ff46d58a3597b0` | 60 | 0 | 0 | 0 | 0 |
| realworld | `df796708040f5200ec572b28ab7f88ecee5794dd` | 37 | 0 | 0 | 0 | 0 |
| runed | `78e78987bf4f83691f6f8a0808dfe4260a8d6f09` | 97 | 2 | 0 | 0 | 2 |
| shadcn-svelte | `bca34ee5996de4a66df8be376961b09a1d95cdb2` | 2258 | 7 | 1 | 0 | 6 |
| skeleton | `74aa89538258dfaa5285826695a1eb98e78e43ff` | 735 | 0 | 0 | 0 | 0 |
| svelte.dev | `5e1b24d58151dc1bf09baf77654974b2dea4ea8a` | 732 | 20 | 0 | 19 | 1 |
| sveltekit-blog-starter | `6a1873dca5c2912d49ce38ff76242bed9b513b4c` | 40 | 0 | 0 | 0 | 0 |
| sveltekit-superforms | `8b26bb2c561fce492d41b528d2519bbcee1770ad` | 492 | 0 | 0 | 0 | 0 |
| svelte-sonner | `443a14ad62f4baec6f2a6a3af21695300f6dc6c1` | 35 | 2 | 0 | 1 | 1 |
| threlte | `a1e0018730b88a93a64951bb84581f1f238a0c78` | 1069 | 45 | 0 | 40 | 5 |

**Totals:** 8600 files scanned, 144 findings, **1 CONFIRMED_BUG**, **118 NEEDS_RUNTIME_CHECK**, **25 FALSE_POSITIVE_RULED_OUT**.

Excluded: classic `melt-ui` (no Svelte 5 runes). `evals/repos/` is gitignored; no foreign source committed.

## Confirmed bug (double-checked)

### shadcn-svelte `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`

SHA `bca34ee5996de4a66df8be376961b09a1d95cdb2`. Hazard `effect-async-no-cancel`.

Analyzer evidence: late `getUserMedia` after unmount → `stopCalls=0`, `callbacksAfterUnmount=2`, control `stopCalls=1`.

Manual harness (`scripts/audit-020-repro.ts`):

- Resolve before unmount: `readyCalls: 1`, `stopCalls: 1`
- Resolve after unmount: `readyCalls: 1`, `stopCalls: 0`

Controls: cycle throws `effect_update_depth_exceeded`; derived write throws `state_unsafe_mutation`; carousel live-ref cleanup runs once.

## Improvements from this sweep

- Catch `createSubscriber` extract compile errors (private fields like `#key` in svelte.dev `Persisted.svelte.ts`) so verify does not crash.
- Per-finding confirmer timeout + mount result reuse.
- `$app/server` / `$app/environment` shims including `prerender` (Kit 2.70.4).
- Proxy stubs for unknown packages; `three` `REVISION` string stub.
- Discover/hazard skip on per-file throws.
- CLI human summary line + evidence under each `CONFIRMED_BUG`.

## Remaining gaps

- layerchart / threlte still have many `NEEDS_RUNTIME_CHECK` from missing heavy deps (d3, three extras, WebGPU) and intentional derived DOM writes.
- svelte.dev `Persisted` createSubscriber with private fields stays `NEEDS_RUNTIME_CHECK` (extract cannot compile `#` fields into a freestanding module).
- mode-watcher intentional `$derived` DOM class writes stay `NEEDS_RUNTIME_CHECK`.
- svelte-sonner `Toast.svelte` needs props to mount (`$$props.toast.duration`).

Raw JSON: [audit-findings.json](audit-findings.json).
