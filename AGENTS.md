# AGENTS.md

Instructions for coding agents in `@quang.design/svelte-tla` 0.10.3.

## Runtime

- `bun@1.5.0` (package manager)
- Node `>=22`
- Pass `--conditions=browser` for Svelte client runtime (`test` script and `bin/svelte-tla.mjs` already do)

## Setup and test

```sh
bun install
bun run typecheck
bun test --conditions=browser
bun src/cli.ts check
bun run build
bun run ci
```

## Commands

```sh
bun --conditions=browser src/cli.ts verify --repo . --json
bun --conditions=browser src/cli.ts conformance
bun --conditions=browser src/cli.ts conformance --svelte-path ../svelte/packages/svelte
bun src/cli.ts skill
bun src/cli.ts --skill-path
```

## Exhaustive audit (apps under test)

1. **Layer 1:** `svelte-tla verify --repo . --json` — lifecycle async-after-teardown (`$effect` / `{@attach}` / `onMount`, including helper hops), stale async writes over edits, plus other modeled hazards. Report only `CONFIRMED_BUG`.
2. **Layer 2:** Inventory every stateful surface; model intended product invariants with [tla-ts](https://github.com/aidenybai/tla-ts) (`bun x tla <model>.tla.ts -noTE`). Hardest flows first. No tautological invariants. Trace counterexamples to source, reproduce with a clean control, classify lifecycle vs app race, note `verify` detector gaps. Record modeled and skipped flows.

Class vocabulary: [docs/reframe-async-classes.md](docs/reframe-async-classes.md).

## Architecture

- `src/verify/` — discovery, AppModel IR, tla-ts emit/check, remaining AST hazards, runtime confirmation, report
- `src/harness/` — compile, mount, fuzz, Kit/Svelte probes
- `models/` — 20 TLA+ families, `.cfg` bounds, mutants
- `src/cli.ts` — CLI boundary
- `skills/svelte-tla/SKILL.md` — agent skill

## Invariants

- Promote `CONFIRMED_BUG` only after real Svelte/Kit runtime reproduces the break, then a manual check of the user file. Static hits stay `NEEDS_RUNTIME_CHECK`.
- Do not weaken an invariant to get a pass.
- Never commit `evals/repos` or `evals/.cache`. Publish as `@quang.design/svelte-tla` only (scoped, public). Do not publish the unscoped `svelte-tla` name.
- Reject Java / TLC / `tla2tools`; checker is everystate.

## Exit codes

`verify`: `0` if no `CONFIRMED_BUG`, else `1`.
`conformance`: `0` on pass, `1` on fail.
Unknown flags and bad usage exit `1`.
