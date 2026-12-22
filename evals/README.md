# Evals

Dev-only. This clones public repos into `.cache/` and classifies Svelte 5 rune use. `.cache/` is never committed. Foreign source stays in the cache.

```sh
pnpm eval -- --repo https://github.com/quang-design/quang.design
pnpm eval -- --repo /path/to/local-checkout --cache-dir evals/.cache
```

`--repo` is repeatable. A missing local path is skipped. Each extracted `.svelte`, `.svelte.js`, or `.svelte.ts` file that uses `$state`, `$derived`, `$effect`, `untrack`, or `createSubscriber` is marked `supported`, `unsupported`, or `skipped`. Other `.js` and `.ts` files are included when they use those APIs.

Results go to `evals/.cache/results.json` and a markdown table on stdout.
