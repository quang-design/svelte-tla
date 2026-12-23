# Reframe: what svelte-tla is (two audiences)

`svelte-tla` solves two different problems that share one model suite and one CLI. Do not collapse them — and do not collapse the two **audiences** that use them.

## Two problems

### 1. Formal specification & trace conformance (model side)

Bounded **model checking** of Svelte 5 / SvelteKit runtime contracts: TLA+ / [everystate](https://github.com/mattzcarey/everystate) state machines, seedable fuzz traces, mutation testing, and cross-check against [tla](https://github.com/aidenybai/tla-ts)-style checkers.

Same shape as [kitten/react-tla](https://github.com/kitten/react-tla): a small machine for each API family, checked at `.cfg` bounds — not a proof of every program.

### 2. App-as-model verification (verify side)

`svelte-tla verify` on arbitrary user repos translates the app into an `AppModel` IR of cells, actions, and written conditions, emits bounded `.tla.ts` slices, and model-checks them with [tla-ts](https://tla-ts.com/llms.txt) (`tla` 0.0.24). The emitter prints source names and source `if` conditions. `await` / `.then` split into start and resolve so teardown or an edit can interleave. A callback the parent only passes to a child is edited through that child's handler, so a source edit gate stays in the model. Counterexample traces become findings (`engine: tla-ts`). Runtime confirmation on the pinned Svelte/Kit build still decides `CONFIRMED_BUG`. AST detectors remain for hazards outside the four translated invariants. Those four invariants are `noLateAfterDestroy`, `noStaleOverwrite`, `noStaleNavApply`, and `noHalfAppliedForm`. A `for-of` model unrolls the first two items. An async `$effect`, `{@attach}`, or `onMount` callback does not run the cleanup function it returns. Extract or check failure is reported; there is no silent AST fallback.

## Two audiences (do not collapse them)

| Audience | Primary command | Runtime under test | Success signal |
| --- | --- | --- | --- |
| **App / library authors** | `svelte-tla verify --repo .` | Released pin (`svelte@5.59.2`, `@sveltejs/kit@2.70.4`) | Userland hazards → `CONFIRMED_BUG` / FP / NEEDS |
| **Svelte / Kit core maintainers** | `svelte-tla conformance --svelte-path <packages/svelte>` | **Unreleased** local checkout / PR branch | Models + fuzz traces refine the **candidate** runtime; exit `1` + minimal counterexample on regression |

Core maintainers need a **differential / regression oracle**: the 19 families stay fixed; the implementation under test swaps. That is **conformance testing** of a candidate build against the model, not app bugfinding.

## Expert vocabulary (ranked by build impact for core adoption)

1. **Conformance testing** — Check that an implementation only takes steps the spec allows. Names `conformance` + fuzz traces vs models. [Conformance testing](https://en.wikipedia.org/wiki/Conformance_testing). Ask: “Does this `packages/svelte` refine family `effect` at seed 7?”
2. **Regression oracle** — A fixed checker that fails when a PR breaks prior contracts. Names non-zero exit + counterexample on `--svelte-path`. [Regression testing](https://en.wikipedia.org/wiki/Regression_testing). Ask: “Fail CI if this PR breaks `on-mount` cleanup.”
3. **Test oracle** — The authority that labels a run pass/fail. Here: everystate/`tla` models + seedable traces, not “looks right in the playground.” [Oracle (software testing)](https://en.wikipedia.org/wiki/Oracle_(software_testing)). Ask: “What oracle decided this flush order is illegal?”
4. **Differential testing** — Compare two implementations (pin vs PR) against the same oracle. Names optional dual runs. [Differential testing](https://en.wikipedia.org/wiki/Differential_testing). Ask: “Does pin 5.59.2 pass seed 3 while this PR fails?”
5. **Model checking** — Exhaustive search of a finite model. Names `check` / mutants (implementation-independent). [Model checking](https://en.wikipedia.org/wiki/Model_checking). Ask: “Which invariant failed at these `.cfg` bounds?”
6. **Refinement** — Implementation traces must be allowed by the model. Names `conform` / fuzz. Ask: “Which observation differed?”
7. **Counterexample** — Shortest failing trace (action + state). Names CLI JSON / human output on exit `1`. Ask: “Print the minimal failing seed + observation.”
8. **Seedable reproduction** — Same seed → same fuzz schedule. Names `--seed`. Ask: “Re-run seed 11 only.”
9. **Abstract interpretation** — Over-approx for `verify` (app audience). [Abstract interpretation](https://en.wikipedia.org/wiki/Abstract_interpretation). Ask: “What over-approx caused this static hit?”
10. **Soundiness** — Mostly-sound analyze with known holes (`NEEDS_RUNTIME_CHECK`). Ask: “Is this hole preventable?”
11. **Pin / version mismatch reporting** — Print resolved path + `package.json` version so core never confuses pin vs checkout. Ask: “Which Svelte path and version did this run bind?”
12. **Out-of-scope boundary** — Honest skip for experimental Async Svelte / Remote Functions until modeled. Ask: “Is this family claiming coverage it does not have?”

## Neighboring fields

| Field | Carries over | Breaks |
| --- | --- | --- |
| Spec conformance suites (language / browser) | Fixed suite, swap implementation, fail with counterexample | We check library runtime contracts, not a language grammar |
| React formal harnesses ([react-tla](https://github.com/kitten/react-tla)) | Family models + consumer CLI | Hooks ≠ runes / Kit; we add `--svelte-path` for core |
| Differential testing of compilers | Same tests, two builds | Our “compiler under test” is the Svelte runtime package |

## What core maintainers care about (often skipped)

- Deterministic `--seed` reproduction without `bun test`.
- Fast CLI exit `1` with a **minimal** counterexample (family, seed, observation), not a wall of harness noise.
- Clear print of resolved `--svelte-path` / `SVELTE_TLA_SVELTE_PATH` and version vs the default pin.
- Optional `--kit-path` for Kit families without forcing a Kit checkout for Svelte-only PRs.
- An explicit **out of scope** line for Async Svelte and Remote Functions so a red suite is never misread as “models cover those.”

## Rewritten goal

For app authors, `svelte-tla verify` is an **app-as-model checker**: extract flows, emit tla-ts models, map traces to findings, then confirm on the released pin. For Svelte core, it is a **seedable conformance / regression oracle**: run the 19 bounded models and fuzz traces against any local `packages/svelte` (and optionally Kit), print path + version, and fail with a minimal counterexample when the candidate runtime diverges.

## Objective done criteria

1. `svelte-tla conformance [--svelte-path] [--kit-path] [--only] [--seed] [--json]` works on Bun 1.5.0 and Node ≥22 without requiring `bun test`.
2. Default (no path) uses pinned `svelte@5.59.2`; with `--svelte-path` prints resolved root + version and binds fuzz/runtime imports to that tree.
3. Against a local `packages/svelte` checkout, conformance passes; a synthetic broken copy fails exit `1` with a counterexample.
4. README / SKILL / package version agree; `SYNC_COMMIT` updated; no foreign source under `evals/` committed.
5. `bun run ci` green + Bun/Node tarball smokes (including `conformance`) + GitHub Actions `ci` green on `main`.
