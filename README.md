# svelte-tla

Find bugs in Svelte 5 and SvelteKit with bounded TLA+ models, seedable trace conformance against `svelte@5.59.2` and `@sveltejs/kit@2.70.4`, and a generic AST + runtime verifier.

Tell your agent:

```
Read skills/svelte-tla/SKILL.md and check this Svelte 5 / SvelteKit repo.
```

## Install

This checkout is `0.3.0`. The unscoped npm name `svelte-tla` currently points at an unrelated `0.0.0` placeholder owned by another maintainer. Do not install that package. Install from this private repo or a packed tarball. This project is not published to npm.

```sh
# Bun
bun add -d /path/to/svelte-tla-0.3.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help

# Node 22+
npm pack /path/to/svelte-tla
npm install ./svelte-tla-0.3.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help
```

For SvelteKit route checks, keep `@sveltejs/kit@2.70.4` available (this package depends on it). Pin files `svelte.version` and `kit.version` record the proof pins.

`--help` prints the installed `SKILL.md` path. The CLI re-execs with `--conditions=browser` so Svelte loads the client runtime.

## Commands

```sh
svelte-tla list
svelte-tla find $effect
svelte-tla find redirect
svelte-tla explain '$state.raw'
svelte-tla explain beforeNavigate
svelte-tla check
svelte-tla check --only kit-control-flow
svelte-tla conform state --trace run.jsonl
svelte-tla verify --repo .
svelte-tla verify --repo . --json
```

A pass is **checked at bounds** in each `.cfg`. It is not a proof of every Svelte program.

`verify --repo` walks `.svelte`, `.svelte.ts`, `.svelte.js`, Kit route modules (`+page.ts`, `+page.server.ts`, layouts, hooks), and rune-bearing scripts. It parses with `svelte/compiler` and reports `file:line hazard contract verdict message`.

Verdicts: `CONFIRMED_BUG` (runtime-proven only), `NEEDS_RUNTIME_CHECK`, `FALSE_POSITIVE_RULED_OUT`, `VERIFIED_AT_BOUNDS`, `OUT_OF_SCOPE`.

## Coverage at a glance

19 model families: six core reactivity families, eight additional Svelte 5 families (`state-raw`, `props`, `on-destroy`, `context`, `attach`, `reactive-builtins`, `module-state`, `ssr`), and five SvelteKit families (`kit-load`, `kit-ssr-isolation`, `kit-navigate`, `kit-forms`, `kit-control-flow`).

Out of scope: async runes, attachments beyond `{@attach}` lifecycle, transitions, Remote Functions, and full Kit adapter hosting.

## Develop

```sh
bun install
bun run ci
```

`bun test` needs `--conditions=browser`. The `test` script passes that flag.

Java, TLC, and `tla2tools` are rejected. Primary checker: [everystate](https://github.com/mattzcarey/everystate). Tests cross-check with [tla](https://www.npmjs.com/package/tla).

Evidence: [docs/core-readiness-evidence.md](docs/core-readiness-evidence.md). Audit triage: [docs/audit-triage.md](docs/audit-triage.md).

## Sources

- [kitten/react-tla](https://github.com/kitten/react-tla)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [Svelte 5 docs](https://svelte.dev/docs/svelte), pinned to `svelte@5.59.2`
- [SvelteKit docs](https://svelte.dev/docs/kit), pinned to `@sveltejs/kit@2.70.4`
