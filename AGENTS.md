# AGENTS.md

Instructions for coding agents working on svelte-tla 0.6.0.

## Runtime

- Package manager: `bun@1.5.0`
- Node: `>=22`
- Svelte client runtime needs `--conditions=browser`. The `test` script and `bin/svelte-tla.mjs` pass that flag.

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

App / library authors:

```sh
bun --conditions=browser src/cli.ts verify --repo .
```

Svelte / Kit core maintainers:

```sh
bun --conditions=browser src/cli.ts conformance
bun --conditions=browser src/cli.ts conformance --svelte-path ../svelte/packages/svelte
```

Skill path:

```sh
bun src/cli.ts skill
bun src/cli.ts --skill-path
```

## Architecture

- `src/verify/` — repo discovery, AST hazards, runtime confirmation, report
- `src/harness/` — compile, mount, fuzz, Kit/Svelte runtime probes
- `models/` — 19 TLA+ families, `.cfg` bounds, mutants
- `src/cli.ts` — CLI
- `skills/svelte-tla/SKILL.md` — agent skill

## Verdicts

- `CONFIRMED_BUG` only after the real Svelte/Kit runtime reproduces the contract violation, then a manual check of the user file. Do not promote a static hit on its own.
- `NEEDS_RUNTIME_CHECK` — static hit still unconfirmed
- `FALSE_POSITIVE_RULED_OUT` — runtime showed the contract holds

`verify` exits `0` when there is no `CONFIRMED_BUG`, `1` when there is. `conformance` exits `0` on pass, `1` on fail.

## Repo rules

- Never commit `evals/repos`
- Never publish this package to npm
- Do not install the public `svelte-tla` name; it is an unrelated placeholder
- Java, TLC, and `tla2tools` are rejected; the checker is everystate
