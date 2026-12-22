# svelte-tla

TLA+ models of Svelte 5 reactivity, checked with [everystate](https://github.com/mattzcarey/everystate). Recorded runs of `svelte@5.59.2` are checked with `conform`.

v0 covers `$state`, `$derived`, `$effect`, `untrack`, and `createSubscriber` at small bounds. It does not cover async, `onMount`, SSR, or SvelteKit.

## Commands

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm check:models
pnpm eval -- --repo https://github.com/quang-design/quang.design
```

`svelte-tla check` model-checks every family. `svelte-tla conform <family> --trace file.jsonl` checks a recorded run. A pass covers the model at the bounds in each `.cfg`, not every Svelte program.

Java, TLC, and `tla2tools` are rejected. Set `TLA_CHECKER` only if you need to name the checker. The default is everystate.

## Sources

- [kitten/react-tla](https://github.com/kitten/react-tla)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [JoviDeCroock/graphql-tla](https://github.com/JoviDeCroock/graphql-tla)
- [Svelte 5 reactivity](https://svelte.dev/docs/svelte/$state), pinned to `svelte@5.59.2`
