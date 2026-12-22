# reactive-builtins

Bounded model of `SvelteMap`, `SvelteSet`, `SvelteURL`, and `SvelteDate`.

Checked at `MaxRuns=4`.

## svelte@5.59.2

- `/workspace/node_modules/svelte/src/reactivity/map.js:59` `SvelteMap`
- `/workspace/node_modules/svelte/src/reactivity/map.js:189` `SvelteMap.set` bumps version and size sources
- `/workspace/node_modules/svelte/src/reactivity/set.js:53` `SvelteSet`
- `/workspace/node_modules/svelte/src/reactivity/url.js:42` `SvelteURL`
- `/workspace/node_modules/svelte/src/reactivity/date.js:42` `SvelteDate`
- `/workspace/node_modules/svelte/src/reactivity/index-server.js:1` server exports native `Date`, `Set`, `Map`, and `URL`
- Docs: https://svelte.dev/docs/svelte/svelte-reactivity

Each collection starts empty. One mutation of each kind dirties readers. `flushSync` makes every reader see the latest size, search, or time.

## Invariants

TypeOK, MapCleanSees, SetCleanSees, UrlCleanSees, DateCleanSees.
