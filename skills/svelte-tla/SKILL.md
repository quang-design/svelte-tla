---
name: svelte-tla
description: Check a Svelte 5 or SvelteKit repo against bounded TLA+ models of reactivity, SSR, Kit load/navigation/forms/control-flow, and {@attach}. Use for find, explain, check, conform, conformance (--svelte-path), verify, or skill/--skill-path, and when exhausting a codebase with verify plus tla-ts intention models.
---

# svelte-tla

Use this skill mid-task when a Svelte 5 or SvelteKit change touches modeled APIs below. A pass is **checked at bounds**. Name the family, the `.cfg` constants, and what you did not run.

## Install

Install from this GitHub checkout or a packed `svelte-tla-0.7.0.tgz`. Do not `bun add svelte-tla` or `npm install svelte-tla` from the public registry: that unscoped name currently resolves to an unrelated `0.0.0` placeholder owned by another maintainer. Not published to npm yet.

```sh
bun add -d /path/to/svelte-tla-0.7.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla --help
./node_modules/.bin/svelte-tla skill
```

Node 22+ also works after `npm pack` / `npm install ./svelte-tla-0.7.0.tgz svelte@5.59.2`. Pins: `svelte.version` = `5.59.2`, `kit.version` = `2.70.4`.

## Two-layer exhaustive audit

Copy-paste:

```
Read skills/svelte-tla/SKILL.md.
Layer 1: run svelte-tla verify --repo . --json. Treat only CONFIRMED_BUG as a real Svelte/Kit lifecycle bug.
Layer 2: inventory every stateful surface in the repo (.svelte, .svelte.ts, $state/$effect/{@attach}/stores/async handlers/forms/navigation/timers/races). Hardest flows first. For each flow, write a bounded tla-ts model of intended product invariants (bun x tla <model>.tla.ts -noTE; no tautologies). Trace every counterexample to source lines, discard the model artifact, reproduce survivors in real runtime or headless browser with a clean control before reporting. Classify each verified bug as a Svelte/Kit lifecycle hazard (note any svelte-tla detector gap) or an app-level logic race. Record every flow modeled and every flow read-and-skipped with justification.
```

### Layer 1 — `svelte-tla verify`

```sh
svelte-tla verify --repo . --json
```

Catches modeled lifecycle / reactivity / SSR / routing / `{@attach}` hazards with runtime confirmation. Exit `0` if no `CONFIRMED_BUG`, else `1`. JSON keys: `findings`, `exit`, `filesScanned`.

### Layer 2 — `tla-ts` intention models

Use [tla-ts](https://github.com/aidenybai/tla-ts) (`bun x tla <model>.tla.ts -noTE`) for **product/domain** invariants that `verify` does not model. Exhaust the inventory; do not silently skip surfaces. Forbid invariants that are always true (`|| true`). Prefer short models. Delete model files after the audit unless the user asked to keep them.

## Skill path

```sh
svelte-tla skill
svelte-tla --skill-path
```

## Conformance (core maintainers)

```sh
svelte-tla conformance
svelte-tla conformance --svelte-path ../svelte/packages/svelte
svelte-tla conformance --svelte-path ../svelte/packages/svelte --only attach --seed 7 --json
```

19 everystate model checks + seedable fuzz against the pin or `--svelte-path`. Exit `1` prints family, seed, observations. Bun 1.5.0 and Node ≥22. Async Svelte and Remote Functions stay out of scope.

## Find, explain, check

```sh
svelte-tla list
svelte-tla find '{@attach}'
svelte-tla explain beforeNavigate
svelte-tla check --only attach
```

## Verify hazards

Hazards include async `onMount` cleanup traps, `$effect` cycles, async `$effect` without cancel, `{@attach}` async without cancel ([`{@attach}`](https://svelte.dev/docs/svelte/@attach) runs inside an effect), cleanup live-ref reads, `createSubscriber` gaps, `$derived` side effects, Kit swallowed `redirect`/`error`, SSR shared module state, async `beforeNavigate`, stale loads, and module SSR leaks.

Static hits start as `NEEDS_RUNTIME_CHECK`. Promote `CONFIRMED_BUG` only when the real Svelte/Kit runtime reproduces the break. For `effect-async-no-cancel` / `attach-async-no-cancel`, the confirmer mounts, defers `getUserMedia` / `fetch` / timers, unmounts, then resolves and checks for post-unmount work. For `kit-async-beforenavigate`, confirm only when the callback calls `cancel`. Failed mounts stay `NEEDS_RUNTIME_CHECK`.

## Coverage

| Family | Code | Key citations |
| --- | --- | --- |
| state | `$state`, `flushSync`, `tick` | `sources.js:98`, `batch.js:1592`, `runtime.js:1229` |
| derived | `$derived` / `$derived.by` | `deriveds.js:71`, `constants.js:32-34` |
| effect | `$effect` / `.pre` / `.root` | `effects.js:191/209/249/269` |
| untrack | `untrack` | `runtime.js:1562` |
| create-subscriber | `createSubscriber` | `create-subscriber.js:54` |
| on-mount | `onMount` async cleanup | `index-client.js:91/100/101` |
| state-raw | `$state.raw`, `$state.snapshot` | `CallExpression.js:24`, `proxy.js:41` |
| props | `$props`, `$bindable` | `VariableDeclarator.js:126`, `props.js` |
| on-destroy | `onDestroy` | `index-client.js:115` |
| context | get/set/hasContext | `context.js:102/122/149` |
| attach | `{@attach}` + async teardown | `attachments.js:28`, `attachments/index.js:30` |
| reactive-builtins | SvelteMap/Set/URL/Date | `map.js:59`, `set.js:53`, `url.js:42`, `date.js:42` |
| module-state | `.svelte.ts` / `compileModule` | `compiler/index.js` |
| ssr | `render()`, SSR leak | `internal/server/index.js:71` |
| kit-load | load / depends / invalidate | `client.js:932/2368/2394` |
| kit-ssr-isolation | concurrent SSR shared state | Kit state-management docs |
| kit-navigate | goto / beforeNavigate / afterNavigate | `client.js:2330/2276/2259` |
| kit-forms | enhance / applyAction | `forms.js`, `client.js:2595` |
| kit-control-flow | redirect / error / isRedirect | `exports/index.js:75/90/112/129` |

SYNC_COMMIT: f110b9841f92d7e34c8720a97fe45e41a85daf31

Move `SYNC_COMMIT` forward only after models still describe `svelte@5.59.2` and `@sveltejs/kit@2.70.4`.

## Out of scope

Async runes, transitions, Remote Functions, full Kit adapter hosting, and SSR hydration mismatch beyond the `ssr` / `kit-ssr-isolation` families.
