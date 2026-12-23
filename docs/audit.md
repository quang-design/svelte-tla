# Public verify audit (0.7.0)

`attach-async-no-cancel` (0.7.0) flags `{@attach}` bodies that start async work without cancel/clear/disconnect on teardown ([`{@attach}`](https://svelte.dev/docs/svelte/@attach)).

Pinned runtimes: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

`svelte-tla verify --repo` was run against official `sveltejs/*` checkouts and popular Svelte 5 ecosystem repos (gitignored local clones under `evals/repos/`). Verdicts: `CONFIRMED_BUG` only after runtime confirmation plus a manual check that the hit is not an intentional fixture.

## Summary

| Corpus | Confirmed | Notes |
| --- | ---: | --- |
| Official `sveltejs/*` (svelte, kit, svelte.dev, cli, ai-tools, vite-plugin-svelte, language-tools) | 0 | Many NEEDS under svelte/kit are intentional compiler or runtime fixtures |
| Popular Svelte 5 apps/libs (flowbite-svelte, svelte-dnd-action, svelte-ux, lucide `packages/svelte`, open-webui, shadcn-svelte) | 1 | See below |

`svelte-tla conformance --svelte-path <packages/svelte>` against a local `packages/svelte@5.63.0` tree: pass (seed `1`).

## Confirmed bug

- **huntabyte/shadcn-svelte** @ `bca34ee5996de4a66df8be376961b09a1d95cdb2`
- File: `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`
- Hazard: `effect-async-no-cancel`
- Evidence: async `$effect` continues after unmount (`stopCalls=0`); control cancel path stops the stream (`stopCalls=1`)
- Contract: async work past await must not run after teardown ([`$effect`](https://svelte.dev/docs/svelte/$effect))

No other runtime-confirmed app bugs in this sweep. Async `beforeNavigate` callbacks that never call `cancel()` are `FALSE_POSITIVE_RULED_OUT` ([`beforeNavigate`](https://svelte.dev/docs/kit/$app-navigation#beforeNavigate)).
