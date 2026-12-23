# Reframe: what svelte-tla is

`svelte-tla` looks like one tool, but it solves two different problems that share one pin (`svelte@5.59.2`, `@sveltejs/kit@2.70.4`) and one CLI.

## Two problems (do not collapse them)

### 1. Formal specification & trace conformance (model side)

Bounded **model checking** of Svelte 5 / SvelteKit runtime contracts: TLA+ / [everystate](https://github.com/mattzcarey/everystate) state machines, seedable fuzz traces, mutation testing, and cross-check against [tla](https://github.com/aidenybai/tla-ts)-style checkers.

Same shape as [kitten/react-tla](https://github.com/kitten/react-tla): a small machine for each API family, checked at `.cfg` bounds — not a proof of every program.

### 2. Hybrid static + dynamic program verification (verify side)

`svelte-tla verify` on arbitrary user repos: AST / dataflow **abstract interpretation** over runes and Kit control flow, then bounded concrete / SSR confirmation on the real pinned runtime.

Verdicts:

| Verdict | Meaning |
| --- | --- |
| `CONFIRMED_BUG` | Real runtime reproduced the contract break on the user file. **Must stay at 0 false confirms.** |
| `FALSE_POSITIVE_RULED_OUT` | Static hit; runtime proved the contract did not break. |
| `NEEDS_RUNTIME_CHECK` | Static hit; confirmer could not decide (mount/import failure or undecidable without full app). |
| `VERIFIED_AT_BOUNDS` / `OUT_OF_SCOPE` | Model-side only. |

## Expert vocabulary (ranked by how much they change the build)

1. **Model checking** — Exhaustively explore a finite model against invariants. Names the 19 families + `check` / mutants. [Model checking](https://en.wikipedia.org/wiki/Model_checking). Ask: “Which invariant failed at these `.cfg` bounds?”
2. **Refinement / conformance** — Implementations must only take steps the model allows. Names `conform` + fuzz traces. Ask: “Does this JSONL trace refine the family?”
3. **Abstract interpretation** — Sound over-approx of program behavior without full execution. Names static hazard detectors. [Abstract interpretation](https://en.wikipedia.org/wiki/Abstract_interpretation). Ask: “What over-approx caused this static hit?”
4. **Soundiness** — Practical analyzers that are mostly sound, with known holes. Names why `NEEDS_RUNTIME_CHECK` exists. Ask: “Is this hole preventable or undecidable?”
5. **Runtime confirmation** — Concrete execution that promotes or demotes a static hit. Names `src/verify/runtime.ts`. Ask: “What evidence upgrades this to CONFIRMED_BUG?”
6. **False positive / false confirm** — FP = static hit, runtime safe. False confirm = CONFIRMED_BUG without a real break (**forbidden**).
7. **Mutation testing** — Named mutants must kill invariants. Names `models/*/*.mutants.json`. Ask: “Does every invariant have a killing mutant?”
8. **Bounded checking** — Finite constants in `.cfg`; not universal proof. Ask: “What did we not explore past these bounds?”
9. **SSR request isolation** — Kit server modules must not leak `$state` across requests. Names `kit-ssr-isolation` / `kit-shared-module-state`. Ask: “Do two SSR renders share module state?”
10. **Effect lifecycle contract** — `$effect` teardown / cancel / depth rules from Svelte client runtime. Names cycle, async-cancel, cleanup hazards. Docs: [$effect](https://svelte.dev/docs/svelte/$effect). Citations: `svelte/src/internal/client/reactivity/sources.js:149`, `svelte/src/index-client.js:101`.

## Neighboring fields

| Field | Carries over | Breaks |
| --- | --- | --- |
| TLA+ / industrial model checking ([Lamport](https://lamport.azurewebsites.net/tla/tla.html)) | Invariants, bounded exploration, counterexamples | We model library contracts, not distributed protocols |
| React formal harnesses ([react-tla](https://github.com/kitten/react-tla)) | Family models + consumer verify CLI | Different runtime (hooks vs runes / Kit) |
| Static analysis / abstract interpretation | Over-approx → confirm pipeline | Svelte runes / SSR need concrete confirmation |

## What operators often skip

- Separating model CI (families/mutants/fuzz) from verify precision (NEEDS/FP/CONFIRMED).
- Treating every `NEEDS_RUNTIME_CHECK` as a product bug — many are confirmer mount holes.
- Allowing a single false `CONFIRMED_BUG` to poison trust.

## Rewritten goal

`svelte-tla` is a **bounded model checker** for Svelte 5 / SvelteKit contracts **and** a **soundy hybrid verifier** that turns AST hazards into runtime-proven bugs or ruled-out false alarms. Hill-climbing means: keep model parity green, drive preventable `NEEDS_RUNTIME_CHECK` toward zero, and keep **false confirms at exactly zero**.

## Objective done criteria (0.4.0 hill-climb)

1. **NEEDS ≤ 10** across the 18-repo / 8600-file corpus, down from 72 — every remainder documents a non-trivial undecidability (real Canvas/WebGPU parent, missing binary `?url` asset content needed for behavior, or async work with no interceptable API).
2. **Zero preventable mount/import/heuristic failures** among NEEDS (no missing `?url`/`?raw` stubs, no missing `getContext` fallback, no `Set.add` stub holes, no “all lets are mutable” cleanup false alarms that never execute).
3. **False `CONFIRMED_BUG` count = 0**; every confirm has runtime evidence + manual source double-check.
4. **kit-shared-module-state** and **module-ssr-leak** hits reach a real verdict (CONFIRMED or FP) when the module can load — not stuck on import/SSR harness gaps.
5. **`bun run ci` green** (typecheck, tests, 19 families, mutants, everystate/`tla` parity, fuzz) + Bun 1.5.0 and Node ≥22 tarball smokes + GitHub Actions `check` green on `main` at `0.4.0`.
