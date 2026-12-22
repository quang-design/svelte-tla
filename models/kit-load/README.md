# kit-load

Bounded model of universal vs server `load`, `depends()`, `invalidate()`, `invalidateAll()`, and stale overlapping loads.

Checked at `MaxN=1`, `MaxRuns=2`.

## @sveltejs/kit@2.70.4

- `src/runtime/client/client.js:932` client universal `depends`
- `src/runtime/client/client.js:2368` `invalidate`
- `src/runtime/client/client.js:2394` `invalidateAll`
- `src/runtime/client/client.js:417` `_invalidate`
- `src/runtime/client/client.js:425` `_invalidate` assigns a new `token`
- `src/runtime/client/client.js:457` drops the result when `nav_token !== token`
- `src/runtime/client/client.js:1087` `has_changed`
- `src/runtime/client/client.js:1112` rerun when an invalidated URL matches `uses.dependencies`
- `src/runtime/server/page/load_data.js:102` server `depends`
- `src/runtime/server/page/load_data.js:98` server `fetch` does not add `uses.dependencies`
- `src/runtime/server/page/load_data.js:247` universal `load` on the server gets `depends: noop`
- `src/runtime/shared.js:9` `validate_depends`

Official docs: [Loading data](https://svelte.dev/docs/kit/load), including Universal vs server, `depends`, and rerunning load functions.

A universal `load` on the server cannot record `depends`. Server `fetch` does not register a dependency. `invalidate(url)` reruns `load` only when that URL was recorded. `invalidateAll()` always reruns. A newer token discards the older in-flight load.

## Invariants

TypeOK, ServerUniversalNoDep, UnreadZero, IdleCommitted, RaceToken, StaleDropped, SkipKeepsIdle, HitReruns.
