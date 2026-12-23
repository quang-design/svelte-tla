---
name: svelte-tla
description: Check a Svelte 5 or SvelteKit repo against bounded TLA+ models of reactivity, SSR, Kit, {@attach}, and stale async writes. Use for find, explain, check, conform, conformance (--svelte-path), verify, or skill/--skill-path, and when exhausting a codebase with verify plus tla-ts intention models.
---

# svelte-tla

Use this skill mid-task when a Svelte 5 or SvelteKit change touches modeled APIs below. A pass is **checked at bounds**. Name the family, the `.cfg` constants, and what you did not run.

## Install

Install from this GitHub checkout or a packed `svelte-tla-0.10.0.tgz`. Do not `bun add svelte-tla` or `npm install svelte-tla` from the public registry: that unscoped name currently resolves to an unrelated `0.0.0` placeholder owned by another maintainer. Not published to npm yet.

```sh
bun add -d /path/to/svelte-tla-0.10.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla --help
./node_modules/.bin/svelte-tla skill
```

Node 22+ also works after `npm pack` / `npm install ./svelte-tla-0.10.0.tgz svelte@5.59.2`. Pins: `svelte.version` = `5.59.2`, `kit.version` = `2.70.4`.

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

Translates the app's `$state`, stores, context, handlers, `$effect`, `{@attach}`, `onMount`, async continuations, `load`, navigation, and forms into bounded tla-ts slices. Prints source action names and source conditions. Splits `await` / `.then` into start and resolve. A callback the parent only passes to a child is edited through that child's handler, so a source edit gate stays in the model. Checks `noLateAfterDestroy`, `noStaleOverwrite`, `noStaleNavApply`, and `noHalfAppliedForm` at `maxGen` / `maxInflight` / `maxNav`. A `for-of` model unrolls the first two items. An async `$effect`, `{@attach}`, or `onMount` callback does not run the cleanup function it returns. If extract or the tla-ts check fails, reports that failure. Then confirms traces on the pin. Remaining hazards still use AST + runtime. Findings from the model checker carry `engine: tla-ts` and a trace. Exit `0` if no `CONFIRMED_BUG`, else `1`. Checker docs: [tla-ts llms.txt](https://tla-ts.com/llms.txt).

### Layer 2 — `tla-ts` intention models

Use [tla-ts](https://github.com/aidenybai/tla-ts) (`bun x tla <model>.tla.ts -noTE`) for product/domain invariants `verify` does not cover. Exhaust the inventory; no tautologies (`|| true`).

## Verify invariants (app → tla-ts)

See [docs/reframe.md](../../docs/reframe.md) and [docs/reframe-async-classes.md](../../docs/reframe-async-classes.md).

1. **No late work after teardown** — `{@attach}`, `$effect`, `onMount`, including helper hops and same-repo `import()`. Invariant `noLateAfterDestroy`. See [attachments](https://svelte.dev/docs/svelte/@attach) and [`$effect`](https://svelte.dev/docs/svelte/$effect).
2. **No stale async overwrite of a newer write** — including cross-file prop callbacks, stores, and context. Invariant `noStaleOverwrite`. Opt out with `svelte-tla-ignore: last-write-wins`.
3. **No stale load after navigate** — Kit load must not apply for a page the user left. Invariant `noStaleNavApply`. See [Kit load](https://svelte.dev/docs/kit/load).
4. **No half-applied form/request** — multi-cell writes after await without failure compensation visible in the code. Invariant `noHalfAppliedForm`.

Findings that come from the checker set `engine: tla-ts` and include the counterexample `trace`. Promote `CONFIRMED_BUG` only when the pin runtime reproduces the break. A clean slice is `VERIFIED_AT_BOUNDS`.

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

SYNC_COMMIT: f92e7a650fde7e9e7db892b436424dded76283a6

Move `SYNC_COMMIT` forward only after models still describe `svelte@5.59.2` and `@sveltejs/kit@2.70.4`.

## Out of scope

Async runes, transitions, Remote Functions, and full Kit adapter hosting. Opaque external `await` / `.then` is modeled as an unbound async step when the continuation writes local state.
