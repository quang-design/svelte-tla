---
name: svelte-tla
description: Check a Svelte 5 or SvelteKit repo against bounded TLA+ models of reactivity, SSR, and Kit load/navigation/forms/control-flow. Use for find, explain, check, conform, conformance (--svelte-path), verify, or skill/--skill-path, and when a counterexample must be retold in Svelte steps.
---

# svelte-tla

Use this skill mid-task when a Svelte 5 or SvelteKit change touches modeled APIs below. A pass is **checked at bounds**. Name the family, the `.cfg` constants, and what you did not run.

## Install

Install from this checkout or a packed `svelte-tla-0.6.0.tgz`. Do not `bun add svelte-tla` or `npm install svelte-tla` from the public registry: that unscoped name currently resolves to an unrelated `0.0.0` placeholder owned by another maintainer. This project stays private and is not published to npm.

```sh
bun add -d /path/to/svelte-tla-0.6.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla --help
./node_modules/.bin/svelte-tla skill
```

Node 22+ also works after `npm pack` / `npm install ./svelte-tla-0.6.0.tgz svelte@5.59.2`. Pins: `svelte.version` = `5.59.2`, `kit.version` = `2.70.4`. `skill` and `--skill-path` print the installed `SKILL.md` absolute path. `--help` also prints that path.

## One-prompt workflow

```
Read skills/svelte-tla/SKILL.md and check this Svelte 5 / SvelteKit repo.
```

Then run `svelte-tla verify --repo .` (add `--json` for structured findings). For a model question, `find` / `explain` / `check --only <family>`. For a local `packages/svelte` PR, `svelte-tla conformance --svelte-path <dir>`.

## Skill path

```sh
svelte-tla skill
svelte-tla --skill-path
```

`skill` prints the absolute `SKILL.md` path and the first lines of the file. `--skill-path` prints only the absolute path.

## Conformance (core maintainers)

```sh
svelte-tla conformance
svelte-tla conformance --svelte-path ../svelte/packages/svelte
svelte-tla conformance --svelte-path ../svelte/packages/svelte --only effect --seed 7 --json
SVELTE_TLA_SVELTE_PATH=../svelte/packages/svelte svelte-tla conformance --seed 1
```

Runs all 19 everystate model checks plus seedable fuzz traces against the pinned runtime or a local `--svelte-path` / `SVELTE_TLA_SVELTE_PATH` tree. Prints resolved path + version. On a runtime regression, exits `1` with a minimal counterexample (family, seed, observations). Optional `--kit-path` / `SVELTE_TLA_KIT_PATH`. Works on Bun 1.5.0 and Node ≥22 without `bun test`. Experimental Async Svelte and Remote Functions stay out of scope.

## Find and explain

```sh
svelte-tla list
svelte-tla find $effect
svelte-tla find redirect
svelte-tla explain '$state.raw'
svelte-tla explain beforeNavigate
svelte-tla explain createSubscriber
```

`explain` names the family, the invariants, and the model directory. Lookup runs no check. Each family README cites installed `svelte@5.59.2` or `@sveltejs/kit@2.70.4` file:line symbols plus official docs URLs.

## Check models

```sh
svelte-tla check
svelte-tla check --only kit-control-flow
```

Java, TLC, and `tla2tools` are rejected. The default checker is everystate. Tests also run `tla` and assert matching pass/fail plus equal distinct state counts.

## Verify a repo

```sh
svelte-tla verify --repo .
svelte-tla verify --repo . --json
```

`verify` walks `.svelte`, `.svelte.ts`, `.svelte.js`, Kit routes (`+page.ts`, `+page.server.ts`, `+layout.ts`, `+layout.server.ts`, `+server.ts`, `hooks.server.ts`, page/layout components), and rune-bearing scripts. It parses with `svelte/compiler` / `compileModule` and reports `file:line hazard contract verdict message`.

Hazards include async `onMount` cleanup traps, `$effect` cycles, async `$effect` without cancel, cleanup live-ref reads, `createSubscriber` lifecycle gaps, `$derived` side effects, Kit swallowed `redirect`/`error`, SSR shared module state, async `beforeNavigate`, stale loads, and module SSR leaks.

A static hit starts as `NEEDS_RUNTIME_CHECK`. Runtime confirmation promotes `CONFIRMED_BUG` only when the real Svelte/Kit runtime reproduces the contract violation on the user file (or an AST extract of that file). That includes `effect-async-no-cancel`: the confirmer mounts the real component, defers controllable async APIs (`getUserMedia` / `fetch`), unmounts, then resolves and checks for leaked tracks or post-unmount callbacks. Checkout packages (`runed`, `bits-ui`, …) compile from source so docs mounts work. Failed mounts stay `NEEDS_RUNTIME_CHECK`. Proven safe cleanups (for example a carousel `api.off` live-ref) become `FALSE_POSITIVE_RULED_OUT`.

## Conform a trace

```sh
svelte-tla conform state --trace run.jsonl
```

Each JSONL line is a `TraceObservation`: optional `action`, required `state`. Seedable fuzz in `src/harness/fuzz.ts` generates traces against real `svelte@5.59.2` (and Kit contract stubs) and conforms them.

## Read a failure

Exit 12 means an invariant failed. A conform mismatch means the recorded run is not a behaviour of the model.

Read the printed counterexample. `/statechart` is the name of the trace view. Retell each step in Svelte or Kit words.

Then decide whether the code broke the promise or the model allowed a step the code cannot take. Do not weaken an invariant to get a pass.

Mutants in `models/*/*.mutants.json` flip one action so a named invariant fails. A check that cannot fail is not evidence.

## Bounds

Each `.cfg` sets small constants such as `MaxN` and `MaxRuns`. `CHECK_DEADLOCK FALSE` is set because a finished run can stop. The result is checked at those bounds.

## Coverage

| Family | Code | Key citations |
| --- | --- | --- |
| state | `$state`, `flushSync`, `tick` | `sources.js:98`, `batch.js:1592`, `runtime.js:1229` |
| derived | `$derived` / `$derived.by`, status bits | `deriveds.js:71`, `constants.js:32-34` |
| effect | `$effect` / `.pre` / `.root`, tracking | `effects.js:191/209/249/269` |
| untrack | `untrack` in effect and derived | `runtime.js:1562` |
| create-subscriber | `createSubscriber` | `create-subscriber.js:54` |
| on-mount | `onMount` async cleanup trap | `index-client.js:91/100/101` |
| state-raw | `$state.raw`, `$state.snapshot` | `CallExpression.js:24`, `proxy.js:41`, `clone.js:21` |
| props | `$props`, `$bindable` | `VariableDeclarator.js:126`, `props.js` |
| on-destroy | `onDestroy` | `index-client.js:115` |
| context | get/set/hasContext | `context.js:102/122/149` |
| attach | `{@attach}` | `attachments/index.js:30` |
| reactive-builtins | SvelteMap/Set/URL/Date | `map.js:59`, `set.js:53`, `url.js:42`, `date.js:42` |
| module-state | `.svelte.ts` / `compileModule` | `compiler/index.js` `compileModule` |
| ssr | `render()`, SSR leak | `internal/server/index.js:71` |
| kit-load | load / depends / invalidate | `client.js:932/2368/2394` |
| kit-ssr-isolation | concurrent SSR shared state | Kit state-management docs |
| kit-navigate | goto / beforeNavigate / afterNavigate | `client.js:2330/2276/2259` |
| kit-forms | enhance / applyAction | `forms.js`, `client.js:2595` |
| kit-control-flow | redirect / error / isRedirect | `exports/index.js:75/90/112/129` |

SYNC_COMMIT: 57cacc6d683b9a68aff3fa885cd3dbb8bf6d71a9

Move `SYNC_COMMIT` forward only after you confirm the models still describe `svelte@5.59.2` and `@sveltejs/kit@2.70.4` at that commit. Local `sveltejs/svelte` `packages/svelte@5.63.0` at `27792bd0186a7e0ba05f4e0eb0159ca0e145fa60` also passes `conformance` seeds `1,2,3,7,11`.

## Out of scope

Async runes, transitions, Remote Functions, full Kit adapter hosting, and SSR hydration mismatch beyond the `ssr` / `kit-ssr-isolation` families.
