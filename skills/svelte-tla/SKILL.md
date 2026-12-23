---
name: svelte-tla
description: Check a Svelte 5 or SvelteKit repo against bounded TLA+ models of reactivity, SSR, Kit, {@attach}, and stale async writes. Use for find, explain, check, conform, conformance (--svelte-path), verify, or skill/--skill-path, and when exhausting a codebase with verify plus tla-ts intention models.
---

# svelte-tla

Use this skill mid-task when a Svelte 5 or SvelteKit change touches modeled APIs below. A pass is **checked at bounds**. Name the family, the `.cfg` constants, and what you did not run.

## Install

Install from this GitHub checkout or a packed `svelte-tla-0.9.0.tgz`. Do not `bun add svelte-tla` or `npm install svelte-tla` from the public registry: that unscoped name currently resolves to an unrelated `0.0.0` placeholder owned by another maintainer. Not published to npm yet.

```sh
bun add -d /path/to/svelte-tla-0.9.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla --help
./node_modules/.bin/svelte-tla skill
```

Node 22+ also works after `npm pack` / `npm install ./svelte-tla-0.9.0.tgz svelte@5.59.2`. Pins: `svelte.version` = `5.59.2`, `kit.version` = `2.70.4`.

## Two-layer exhaustive audit

Copy-paste:

```
Read skills/svelte-tla/SKILL.md.
Layer 1: run svelte-tla verify --repo . --json. Treat only CONFIRMED_BUG as a real bug.
Layer 2: inventory every stateful surface (.svelte, .svelte.ts, $state/$effect/{@attach}/stores/async handlers/forms/navigation/timers/races). Hardest flows first. For each flow, write a bounded tla-ts model of intended product invariants (bun x tla <model>.tla.ts -noTE; no tautologies). Trace every counterexample to source lines, discard the model artifact, reproduce survivors in real runtime or headless browser with a clean control before reporting. Classify each verified bug as a Svelte/Kit lifecycle hazard (note any svelte-tla detector gap) or an app-level logic race. Record every flow modeled and every flow read-and-skipped with justification.
```

### Layer 1 — `svelte-tla verify`

```sh
svelte-tla verify --repo . --json
```

Extracts an app model, checks bounded tla-ts slices for lifecycle async, stale writes, stale loads, and form half-apply, then confirms traces on the pin. Remaining hazards still use AST + runtime. Findings from the model checker carry `engine: tla-ts` and a trace. Exit `0` if no `CONFIRMED_BUG`, else `1`.

### Layer 2 — `tla-ts` intention models

Use [tla-ts](https://github.com/aidenybai/tla-ts) (`bun x tla <model>.tla.ts -noTE`) for product/domain invariants `verify` does not cover. Exhaust the inventory; no tautologies (`|| true`).

## Verify hazard classes (from TLA+)

See [docs/reframe-async-classes.md](../../docs/reframe-async-classes.md).

1. **Lifecycle async after teardown** — `{@attach}`, `$effect`, `onMount`. Async may live only in helpers / observer callbacks. Weak cleanup (`disconnect` / `clearTimeout` without a dispose gate) is not enough. Models: `attach` (`NoLateAfterDestroy`, `UnmountCancelsInflight`). Hazards: `attach-async-no-cancel`, `effect-async-no-cancel`, `onmount-async-no-cancel`.
2. **Stale async write over a concurrent edit** — async handler writes editable `$state` after `await` without a generation/editing/abort guard. Model: `stale-async-write` (`NoStaleWrite`). Hazard: `stale-async-write`.

Static hits start as `NEEDS_RUNTIME_CHECK`. Promote `CONFIRMED_BUG` only when the pin runtime reproduces the break.

## Skill path

```sh
svelte-tla skill
svelte-tla --skill-path
```

## Conformance (core maintainers)

```sh
svelte-tla conformance
svelte-tla conformance --svelte-path ../svelte/packages/svelte --only attach --seed 7 --json
```

20 everystate model checks + seedable fuzz. Bun 1.5.0 and Node ≥22.

## Find, explain, check

```sh
svelte-tla list
svelte-tla find '{@attach}'
svelte-tla explain stale-async-write
svelte-tla check --only attach
```

## Coverage

| Family | Code | Key citations |
| --- | --- | --- |
| state | `$state`, `flushSync`, `tick` | `sources.js:98`, `batch.js:1592` |
| derived | `$derived` / `$derived.by` | `deriveds.js:71` |
| effect | `$effect` / `.pre` / `.root` | `effects.js:191/209/249/269` |
| untrack | `untrack` | `runtime.js:1562` |
| create-subscriber | `createSubscriber` | `create-subscriber.js:54` |
| on-mount | `onMount` | `index-client.js:91/100/101` |
| state-raw | `$state.raw` | `CallExpression.js:24` |
| props | `$props`, `$bindable` | `props.js` |
| on-destroy | `onDestroy` | `index-client.js:115` |
| context | get/set/hasContext | `context.js` |
| attach | `{@attach}` + helper-hop async | `attachments.js:28` |
| stale-async-write | late write vs edit ownership | docs/reframe-async-classes.md |
| reactive-builtins | SvelteMap/Set/URL/Date | `map.js` / `set.js` |
| module-state | `.svelte.ts` | `compiler/index.js` |
| ssr | `render()` | `internal/server/index.js:71` |
| kit-load | load / depends / invalidate | `client.js:932/2368` |
| kit-ssr-isolation | concurrent SSR | Kit state-management docs |
| kit-navigate | goto / beforeNavigate | `client.js:2330/2276` |
| kit-forms | enhance / applyAction | `forms.js` |
| kit-control-flow | redirect / error | `exports/index.js` |

SYNC_COMMIT: 67a2a39368d87389ff817dcc8c3fafdc060e29ad

Move `SYNC_COMMIT` forward only after models still describe `svelte@5.59.2` and `@sveltejs/kit@2.70.4`.

## Out of scope

Async runes, transitions, Remote Functions, full Kit adapter hosting, cross-file edit ownership with no local name hints, and async only inside opaque external packages.
