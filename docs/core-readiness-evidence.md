# svelte-tla 0.2.0 core-readiness evidence

Goal: react-tla-grade readiness for anyone using Svelte 5 or SvelteKit. Private package. Not published to npm.

Pins: `svelte@5.59.2` (`svelte.version`), `@sveltejs/kit@2.70.4` (`kit.version`). Citations use installed `node_modules` trees.

Hillclimb metric: grounded families with README citations + fuzz + everystate/tla cross-check + named mutants, plus runtime-confirmed verify precision (0 false `CONFIRMED_BUG`). Baseline at `0.1.0`: 6 families. Final: **19 families**, 115 mutants, 9-repo audit.

## 1. react-tla parity

Adopted from [kitten/react-tla](https://github.com/kitten/react-tla):

- One-prompt agent entry via `skills/svelte-tla/SKILL.md`
- `find` / `explain` / `check` / `conform` / `verify` CLI surface
- "Checked at bounds" honesty and mutant-backed invariants
- Version pin files for replay (`svelte.version`, `kit.version`)
- Structured verify JSON and human-readable findings

Not copied: 675-module React LLP corpus, Flight conformance adapters, npm publish under a scoped name.

## 2. Svelte 5.59.2 + Kit 2.70.4 file/line mapping

See each `models/*/README.md`. Highlights:

| Area | Citation |
| --- | --- |
| `$state` / set | `svelte/.../sources.js:98`, `:202` |
| status bits | `svelte/.../constants.js:32-34` |
| `derived` | `svelte/.../deriveds.js:71` |
| `$effect.tracking` | `svelte/.../effects.js:191` |
| `flushSync` / `tick` | `batch.js:1592`, `runtime.js:1229` |
| `untrack` | `runtime.js:1562` |
| `onMount` Promise trap | `index-client.js:91/100/101` |
| `$state.raw` / snapshot | `CallExpression.js:24`, `proxy.js:41`, `clone.js:21` |
| `onDestroy` | `index-client.js:115` |
| context | `context.js:102/122/149` |
| attachments | `attachments/index.js:30` |
| SvelteMap/Set/URL/Date | `map.js:59`, `set.js:53`, `url.js:42`, `date.js:42` |
| SSR `render` | `internal/server/index.js:71` |
| Kit `depends`/`invalidate` | `kit/.../client.js:932/2368/2394` |
| Kit navigate | `client.js:2330/2276/2259` |
| Kit forms | `forms.js`, `client.js:2595` |
| Kit redirect/error | `exports/index.js:75/90/112/129` |

Official docs: [Svelte](https://svelte.dev/docs/svelte), [SvelteKit](https://svelte.dev/docs/kit).

## 3. Fuzz conformance

Command: `bun test --conditions=browser tests/fuzz.test.ts` (and measured harness run).

| Metric | Value |
| --- | ---: |
| Families | 19 |
| Seeds | 5 (`1,2,3,7,11`) |
| Traces | 95 |
| Ops | 385 |
| Conform failures | 0 |

## 4. everystate vs tla state counts

| Family | everystate | tla | distinct |
| --- | --- | --- | ---: |
| state | ok | success | 40292 |
| derived | ok | success | 301860 |
| effect | ok | success | 27864 |
| untrack | ok | success | 21132 |
| create-subscriber | ok | success | 434 |
| on-mount | ok | success | 13 |
| state-raw | ok | success | 204 |
| props | ok | success | 6 |
| on-destroy | ok | success | 5 |
| context | ok | success | 9 |
| attach | ok | success | 16 |
| reactive-builtins | ok | success | 340 |
| module-state | ok | success | 33 |
| ssr | ok | success | 15 |
| kit-load | ok | success | 219 |
| kit-ssr-isolation | ok | success | 2277 |
| kit-navigate | ok | success | 16 |
| kit-forms | ok | success | 25 |
| kit-control-flow | ok | success | 23 |

No checker discrepancy.

## 5. Mutant matrix

Every `.cfg` invariant has a mutant that fails that named invariant. **115** mutants across 19 families.

## 6. Generic verify

AST discovery via `svelte/compiler` + `compileModule` for `.svelte.ts` / `.svelte.js`. Kit route discovery included. Runtime confirmation required for `CONFIRMED_BUG`.

Fixture true positives that become `CONFIRMED_BUG` with runtime proof: async `onMount` cleanup, unguarded `$effect` cycle, `$derived` write, swallowed `redirect()` without `isRedirect`, module `$state` leak across two SSR `render()` calls.

Guarded cycles and `untrack` writes inside `$derived` are not confirmed as bugs.

## 7. Multi-repo audit precision

Details: [audit-triage.md](audit-triage.md), [audit-findings.json](audit-findings.json).

| repo | SHA | files | findings | CONFIRMED_BUG | NEEDS_RUNTIME_CHECK | FALSE_POSITIVE_RULED_OUT |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| runed | `78e7898…` | 97 | 2 | 0 | 1 | 1 |
| bits-ui | `b742f2b…` | 826 | 5 | 0 | 5 | 0 |
| mode-watcher | `1eb14b4…` | 26 | 1 | 0 | 1 | 0 |
| quang.design | `341e49d…` | 60 | 0 | 0 | 0 | 0 |
| bluesky-client | `4ff6ebd…` | 39 | 1 | 0 | 0 | 1 |
| how-to-pass-reactive-props… | `ae951d3…` | 2 | 0 | 0 | 0 | 0 |
| realworld | `df79670…` | 37 | 0 | 0 | 0 | 0 |
| shadcn-svelte | `bca34ee…` | 2258 | 7 | 0 | 1 | 6 |
| sveltekit-blog-starter | `6a1873d…` | 40 | 0 | 0 | 0 | 0 |

Totals: 16 findings, **0 analyzer `CONFIRMED_BUG`**, 8 `NEEDS_RUNTIME_CHECK`, 8 `FALSE_POSITIVE_RULED_OUT`.

First noisy pass: 48 findings → 16 after detector root-cause fixes (`$props` type walk, Kit load heuristic, module SSR overflag).

### Runtime-confirmed bug (analyzer left `NEEDS_RUNTIME_CHECK`)

**shadcn-svelte** `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204` at `bca34ee5996de4a66df8be376961b09a1d95cdb2`.

`$effect` awaits `getUserMedia` without a cancel token. Cleanup only stops tracks if `stream` is already set. Late resolution after unmount leaves the stream live (`readyCalls: 1`, `stopCalls: 0`).

```sh
bun --conditions=browser scripts/audit-020-repro.ts
```

`effect-async-no-cancel` has no automatic confirmer yet, so the analyzer verdict stays `NEEDS_RUNTIME_CHECK` while the harness proves the bug. No synthetic snippet was used.

### False positives ruled out

Bluesky carousel `carousel.svelte:77` remains `FALSE_POSITIVE_RULED_OUT` (live-ref `api.off`, cleanup ran once).

### Remaining gaps

- Docs mounts with unstubbed library exports stay `NEEDS_RUNTIME_CHECK`.
- `effect-async-no-cancel` lacks an automatic confirmer (manual harness exists).
- Full Kit adapter hosting and Remote Functions are out of scope.

## 8. Packaging smoke (Bun + Node)

Version `0.2.0`. Pack includes `bin`, `dist`, `models`, `skills`, `README.md`.

### Bun smoke

```text
bun 1.5.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
svelte-tla explain <family-or-api>
svelte-tla check [--only <family>]
svelte-tla conform <family> --trace <file.jsonl>
svelte-tla verify --repo <path> [--json]

families 19
redirect -> kit-control-flow
redirect and error throw. A catch that does not rethrow hides them from SvelteKit.
invariants: TypeOK, SwallowBlocksKit, RedirectOnlyIfRedirect, ErrorOnlyIfHttp, RethrowHandled, UncaughtHandled
ssr: ok (exit 0)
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
state: ok (exit 0)
```

### Node >=22 smoke

```text
node v22.24.0
svelte-tla help
svelte-tla list
svelte-tla find [query]
svelte-tla explain <family-or-api>
svelte-tla check [--only <family>]
svelte-tla conform <family> --trace <file.jsonl>
svelte-tla verify --repo <path> [--json]

families 19
$state.raw -> state-raw
$state.raw skips the proxy. Nested writes stay silent until the binding is replaced. $state.snapshot clones.
invariants: TypeOK, DeepCleanSees, RawReplaceSees, RawMutateSilent, SnapFreshCopy
kit-control-flow: ok (exit 0)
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
state: ok (exit 0)
```

## 9. Local CI

```sh
bun run ci
```

Result at ship time: typecheck pass, full test suite pass, `svelte-tla check` ok for 19 families, `dist/` built.
