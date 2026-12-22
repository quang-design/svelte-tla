# svelte-tla

Find bugs in Svelte 5 reactivity with bounded TLA+ models, seedable trace conformance against `svelte@5.59.2`, and a generic AST repo verifier.

Tell your agent:

```
Read skills/svelte-tla/SKILL.md and check this Svelte 5 repo.
```

## Install

This checkout is `0.1.0`. The unscoped npm name `svelte-tla` currently points at an unrelated `0.0.0` placeholder owned by another maintainer. Do not install that package. Install from this repo or a packed tarball.

```sh
# Bun
bun add -d /path/to/svelte-tla-0.1.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help

# Node 22+
npm pack /path/to/svelte-tla
npm install ./svelte-tla-0.1.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help
```

`--help` prints the installed `SKILL.md` path. The CLI re-execs with `--conditions=browser` so Svelte loads the client runtime.

## Commands

```sh
svelte-tla list
svelte-tla find $effect
svelte-tla explain $state
svelte-tla check
svelte-tla check --only state
svelte-tla conform state --trace run.jsonl
svelte-tla verify --repo .
svelte-tla verify --repo . --json
```

A pass is **checked at bounds** in each `.cfg`. It is not a proof of every Svelte program.

`0.1.0` covers `$state`, `$derived`, `$effect`, `untrack`, `createSubscriber`, and `onMount`, including the async `onMount` cleanup trap. It also covers `$state.raw`, `$props`, `onDestroy`, context, `{@attach}`, reactive builtins, module `$state`, and `render()` from `svelte/server`. Kit families `kit-load`, `kit-ssr-isolation`, `kit-navigate`, `kit-forms`, and `kit-control-flow` model `@sveltejs/kit@2.70.4`. Async runes stay out of scope.

`verify --repo` walks `.svelte` / `.svelte.ts` / `.svelte.js` with `svelte/compiler` and reports hazards as `file:line hazard contract verdict message`. Verdicts are `CONFIRMED_BUG`, `NEEDS_RUNTIME_CHECK`, `FALSE_POSITIVE_RULED_OUT`, `VERIFIED_AT_BOUNDS`, or `OUT_OF_SCOPE`.

## Develop

```sh
bun install
bun run ci
```

`bun test` needs `--conditions=browser`. The `test` script passes that flag. Bun 1.5.0 cannot set export conditions in `bunfig.toml`.

Java, TLC, and `tla2tools` are rejected. The primary checker is [everystate](https://github.com/mattzcarey/everystate). Tests also cross-check with [tla](https://www.npmjs.com/package/tla).

Evidence for core readiness lives in [docs/core-readiness-evidence.md](docs/core-readiness-evidence.md).

## Sources

- [kitten/react-tla](https://github.com/kitten/react-tla)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [Svelte 5 docs](https://svelte.dev/docs/svelte), pinned to `svelte@5.59.2`
