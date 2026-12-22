# Evals

Dev-only. This clones public repos into `.cache/` and executes named Svelte 5 files. `.cache/` is never committed. Foreign source stays in the cache.

```sh
bun run eval
bun run eval -- --repo https://github.com/quang-design/quang.design
bun run eval -- --repo /path/to/local-checkout --cache-dir evals/.cache
```

With no `--repo`, eval runs quang.design, bluesky-client, and how-to-pass-reactive-props-to-a-svelte-app.

Named files are compiled with `svelte.compile({ generate: 'client' })`, mounted in happy-dom, then unmounted. Missing `$lib`, `$app`, and icon packages are stubbed just enough to mount. A file that still cannot compile is `unsupported` with the real error.

`how-to` runs the `createSubscriber` lifecycle from `src/main.js`: start on a tracked read, stop after unmount.

Results go to `evals/.cache/results.json` and a markdown table on stdout.
