# svelte-tla 0.3.0 core-readiness evidence

Goal: expand real-world corpus to ~18 Svelte 5 / Kit repos, harden verify against crash/hang modes, keep zero false `CONFIRMED_BUG`. Private package. Not published to npm.

Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4` (`svelte.version`, `kit.version`).

## Corpus expansion

From 9 repos (0.2.1) to **18** under gitignored `evals/repos/` (shallow clones). Total files scanned: **8600**.

New in this pass: `svelte.dev`, `skeleton`, `melt-ui/next-gen`, `sveltekit-superforms`, `paneforge`, `formsnap`, `svelte-sonner`, `threlte`, `layerchart`. Kept prior nine (Quang + runed/bits-ui/mode-watcher/shadcn/realworld/blog-starter/bluesky/how-to-pass-reactive-props).

Full table and findings: [audit-triage.md](audit-triage.md), [audit-findings.json](audit-findings.json).

### Before → after (analyzer totals)

| Metric | 0.2.1 (9 repos) | 0.3.0 (18 repos) |
| --- | ---: | ---: |
| files scanned | ~3420 | 8600 |
| findings | 16 | 144 |
| CONFIRMED_BUG | 1 | 1 |
| NEEDS_RUNTIME_CHECK | 1 | 118 |
| FALSE_POSITIVE_RULED_OUT | 14 | 25 |

Higher NEEDS count is mostly large docs apps (layerchart, threlte, svelte.dev) that need heavy graphics deps or intentionally write DOM from `$derived`.

## Confirmed real bug

**shadcn-svelte** `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204` at `bca34ee5996de4a66df8be376961b09a1d95cdb2`.

Hazard `effect-async-no-cancel`. Contract `svelte/src/index-client.js:101` (onMount Promise cleanup trap; same async-after-unmount class as `$effect`).

Runtime evidence: unmount before `getUserMedia` resolve leaves media tracks live (`stopCalls=0`) and fires ready callbacks after destroy (`callbacksAfterUnmount=2`); control resolves before unmount (`stopCalls=1`).

Manual harness (`scripts/audit-020-repro.ts`): late resolve → `stopCalls: 0`; early resolve → `stopCalls: 1`. Zero synthetic snippets counted as user bugs.

## Improvements shipped from the sweep

| Gap | Fix |
| --- | --- |
| svelte.dev crash on `#key` in createSubscriber extract | catch CompileError → NEEDS; wrap confirmers |
| layerchart missing `prerender` | `$app/server` / `$app/environment` shims |
| melt missing `useEventListener` | Proxy named-export stubs |
| threlte `REVISION.replace` | `three` stub exports string `REVISION` |
| shadcn hang risk under batch load | confirmer timeout + mount reuse |
| CLI DX | summary counts + evidence under each `CONFIRMED_BUG` |

## Families (unchanged)

19 model families, 115 mutants, everystate/`tla` distinct counts match, fuzz seeds `1,2,3,7,11` across families.

Key citations remain in `models/*/README.md` (e.g. `index-client.js:101` onMount Promise trap, Kit `exports/index.js:112` redirect).

## Packaging smoke

### Bun

```text
bun 1.5.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
effect: ok (exit 0)
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 3,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: src/App.svelte async onMount returned a Promise cleanup that did not run after unmount"
    }
  ],
  "exit": 1
}
```

### Node >=22

```text
node v22.24.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
families 19
on-mount: ok (exit 0)
{
  "findings": [
    {
      "file": "src/App.svelte",
      "line": 3,
      "hazard": "async-onmount-cleanup",
      "contract": "svelte/src/index-client.js:101",
      "verdict": "CONFIRMED_BUG",
      "message": "async onMount returns a cleanup function; Svelte ignores a Promise return",
      "column": 3,
      "evidence": "runtime: src/App.svelte async onMount returned a Promise cleanup that did not run after unmount"
    }
  ],
  "exit": 1
}
```

## Local CI

`bun run ci`: typecheck, full tests, 19-family check, build.
