# svelte-tla

Find bugs in Svelte 5 reactivity with bounded TLA+ models, trace conformance against `svelte@5.59.2`, and a repo verifier.

Tell your agent:

```
Read skills/svelte-tla/SKILL.md and check this Svelte 5 repo.
```

## Install

This checkout is `0.0.1`. The npm name `svelte-tla` currently points at an unrelated `0.0.0` placeholder, so install from this repo or a packed tarball.

```sh
bun add -d /path/to/svelte-tla-0.0.1.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help
```

Node 22+ runs the published CLI. `--help` prints the installed `SKILL.md` path.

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

A pass is checked at the bounds in each `.cfg`. It is not a proof of every Svelte program.

v0.0.1 covers `$state`, `$derived`, `$effect`, `untrack`, `createSubscriber`, and `onMount`. It does not cover async runes, SSR, or SvelteKit.

## Develop

```sh
bun install
bun run ci
bun run eval
```

`bun test` needs `--conditions=browser` so Svelte loads the client runtime. The `test` script passes that flag. Bun 1.5.0 cannot set export conditions in `bunfig.toml`.

Java, TLC, and `tla2tools` are rejected. The checker is [everystate](https://github.com/mattzcarey/everystate).

## Sources

- [kitten/react-tla](https://github.com/kitten/react-tla)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [JoviDeCroock/graphql-tla](https://github.com/JoviDeCroock/graphql-tla)
- [Svelte 5 `$state`](https://svelte.dev/docs/svelte/$state), pinned to `svelte@5.59.2`
