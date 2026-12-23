# Evals

Dev-only helpers. Clones public repos into `.cache/` (or uses a local path) and executes named Svelte 5 files. `.cache/` and `repos/` are gitignored. Foreign source is never committed.

```sh
bun run eval -- --repo https://github.com/example/svelte-app
bun run eval -- --repo /path/to/local-checkout --cache-dir evals/.cache
```

Pass one or more `--repo` flags (HTTPS URL or local checkout). With none, eval exits `1` and prints usage.

Named files for known fixture layouts are compiled with `svelte.compile({ generate: 'client' })`, mounted in happy-dom, then unmounted. Missing `$lib`, `$app`, and icon packages are stubbed just enough to mount. A file that still cannot compile is `unsupported` with the real error.

Results go to `evals/.cache/results.json` and a markdown table on stdout.
