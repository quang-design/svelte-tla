# svelte-tla 0.2.1 core-readiness evidence

Goal: automatic `effect-async-no-cancel` confirmation and real-repo mounts for prior `NEEDS_RUNTIME_CHECK` findings, with zero false `CONFIRMED_BUG`. Private package. Not published to npm.

Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

## 0.2.1 delta vs 0.2.0

| Change | Result |
| --- | --- |
| `confirmEffectAsync` for `effect-async-no-cancel` | shadcn live-waveform → analyzer `CONFIRMED_BUG` |
| Monorepo package compile + named-export shims | 7 of 8 prior NEEDS mounts now execute |
| 9-repo re-audit | 8 NEEDS → 6 FP + 1 CONFIRMED + 1 still NEEDS |

## Families (unchanged from 0.2.0)

19 families. Fuzz: 5 seeds × 19 = 95 traces (ops vary by run). Cross-check everystate/`tla` distinct counts match. Mutants: 115. See `0.2.0` tables in git history and family READMEs for file:line citations.

## Verify upgrades

- `src/verify/runtime.ts` — `confirmEffectAsync` intercepts `getUserMedia` / `fetch`, unmounts before resolve, compares stop/callback signals to a resolve-before-unmount control.
- `src/eval/compile-repo.ts` — maps checkout `package.json` names to source, follows exports/`src/lib`, resolves `$lib`/tsconfig aliases, `svelte-toolbelt` `box` shim, Empty named-export Proxy stubs.

## 9-repo audit precision

Details: [audit-triage.md](audit-triage.md), [audit-findings.json](audit-findings.json).

| Metric | 0.2.0 after precision | 0.2.1 |
| --- | ---: | ---: |
| findings | 16 | 16 |
| CONFIRMED_BUG | 0 | 1 |
| NEEDS_RUNTIME_CHECK | 8 | 1 |
| FALSE_POSITIVE_RULED_OUT | 8 | 14 |

### CONFIRMED_BUG (double-checked)

`shadcn-svelte` `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204` at `bca34ee5996de4a66df8be376961b09a1d95cdb2`.

Analyzer evidence: `stopCalls=0`, `streamDelivered=true`, `callbacksAfterUnmount=2`, `controlStopCalls=1`.

Manual harness agrees (`scripts/audit-020-repro.ts`): late resolve leaves `stopCalls: 0`; early resolve yields `stopCalls: 1`.

### Remaining NEEDS

`mode-watcher` `states.svelte.ts:37` — intentional `$derived` DOM class writes; executes without `state_unsafe_mutation`.

## Packaging smoke

### Bun

```text
bun 1.5.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
effect: ok (exit 0)
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 3,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: src/App.svelte async onMount returned a Promise cleanup that did not run after unmount"
    }
  ],
  "exit": 1
}
```

### Node >=22

```text
node v22.24.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
on-mount: ok (exit 0)
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 3,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: src/App.svelte async onMount returned a Promise cleanup that did not run after unmount"
    }
  ],
  "exit": 1
}
```

## Local CI

`bun run ci`: typecheck, full tests, 19-family check, build.
