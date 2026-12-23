# AGENTS.md

Instructions for coding agents in svelte-tla 0.6.0.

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
bun --conditions=browser src/cli.ts verify --repo .
bun --conditions=browser src/cli.ts conformance
bun --conditions=browser src/cli.ts conformance --svelte-path ../svelte/packages/svelte
bun src/cli.ts skill
bun src/cli.ts --skill-path
```

## Architecture

- `src/verify/` — discovery, AST hazards, runtime confirmation, report
- `src/harness/` — compile, mount, fuzz, Kit/Svelte probes
- `models/` — 19 TLA+ families, `.cfg` bounds, mutants
- `src/cli.ts` — CLI boundary (flag validation, exit codes)
- `skills/svelte-tla/SKILL.md` — agent skill

## Invariants

- Promote `CONFIRMED_BUG` only after real Svelte/Kit runtime reproduces the break, then a manual check of the user file. Static hits stay `NEEDS_RUNTIME_CHECK`.
- Do not weaken an invariant to get a pass.
- Never commit `evals/repos`. Never publish to npm. Do not install the public `svelte-tla` placeholder.
- Reject Java / TLC / `tla2tools`; checker is everystate.

## Exit codes

`verify`: `0` if no `CONFIRMED_BUG`, else `1`.
`conformance`: `0` on pass, `1` on fail.
Unknown flags and bad usage exit `1`.
