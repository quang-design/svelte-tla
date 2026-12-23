# svelte-tla

Find bugs in Svelte 5 and SvelteKit with bounded TLA+ models, seedable trace conformance against `svelte@5.59.2` and `@sveltejs/kit@2.70.4`, and app-as-model `verify` (translate the app's own state, actions, and written conditions to tla-ts, then confirm on the pin).

Two audiences (see [docs/reframe.md](docs/reframe.md)):

1. **App / library authors** — `svelte-tla verify --repo .` against the released pin.
2. **Svelte / Kit core maintainers** — `svelte-tla conformance --svelte-path <packages/svelte>` as a regression oracle against an unreleased local checkout.

Agent docs: [llms.txt](llms.txt) ([llmstxt.org](https://llmstxt.org/)), [AGENTS.md](AGENTS.md) ([agents.md](https://agents.md/)), [skills/svelte-tla/SKILL.md](skills/svelte-tla/SKILL.md) ([Agent Skills](https://agentskills.io/specification)).

### Agent prompt (app / library — exhaustive)

```
Read skills/svelte-tla/SKILL.md.
Layer 1: svelte-tla verify --repo . --json. Treat only CONFIRMED_BUG as a real bug (lifecycle async-after-teardown incl. helper hops; stale async writes over edits; other modeled hazards).
Layer 2: inventory every stateful surface; model intended product invariants with tla-ts (bun x tla <model>.tla.ts -noTE; no tautologies). Hardest flows first. Trace counterexamples to source, discard models, reproduce survivors with a clean control. Classify lifecycle vs app race; note verify detector gaps. Record every flow modeled or skipped with justification.
```

### Agent prompt (Svelte / Kit core)

```
Read skills/svelte-tla/SKILL.md. Run: svelte-tla conformance --svelte-path <packages/svelte>
On exit 1, paste the counterexample (family, seed, observations) before changing models or the runtime.
```

## Install

This checkout documents `0.10.0`. The unscoped npm name `svelte-tla` currently points at an unrelated `0.0.0` placeholder owned by another maintainer. Do not install that package. Not published to npm yet; install from this GitHub repo or a packed tarball.

```sh
# Bun
bun add -d /path/to/svelte-tla-0.10.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help

# Node 22+
npm pack /path/to/svelte-tla
npm install ./svelte-tla-0.10.0.tgz svelte@5.59.2
./node_modules/.bin/svelte-tla help
```

For SvelteKit route checks, keep `@sveltejs/kit@2.70.4` available (this package depends on it). Pin files `svelte.version` and `kit.version` record the proof pins.

`skill` / `--skill-path` and `--help` print the installed `SKILL.md` path. The CLI re-execs with `--conditions=browser` so Svelte loads the client runtime.

## Commands

```sh
svelte-tla list
svelte-tla find $effect
svelte-tla find redirect
svelte-tla explain '$state.raw'
svelte-tla explain beforeNavigate
svelte-tla check
svelte-tla check --only kit-control-flow
svelte-tla conform state --trace run.jsonl
svelte-tla conformance [--svelte-path <dir>] [--kit-path <dir>] [--only <family>] [--seed <n>] [--json]
svelte-tla verify --repo . [--svelte-path <dir>] [--json]
svelte-tla skill
svelte-tla --skill-path
```

A pass is **checked at bounds** in each `.cfg`. It is not a proof of every Svelte program.

### Core maintainer workflow

```sh
# Against an unreleased packages/svelte checkout (Bun 1.5 or Node >=22)
svelte-tla conformance --svelte-path ../svelte/packages/svelte
svelte-tla conformance --svelte-path ../svelte/packages/svelte --only effect --seed 7 --json

# Or via env
SVELTE_TLA_SVELTE_PATH=../svelte/packages/svelte svelte-tla conformance --seed 1
```

Prints the resolved Svelte path + `package.json` version, runs the 20 model checks and seedable fuzz traces, and exits `1` with a minimal counterexample on a runtime regression. Optional `--kit-path` / `SVELTE_TLA_KIT_PATH` binds Kit the same way. Default (no path) uses pinned `svelte@5.59.2`.

`verify --repo` walks `.svelte`, `.svelte.ts`, `.svelte.js`, Kit route modules (`+page.ts`, `+page.server.ts`, layouts, hooks), and rune-bearing scripts. It translates `$state`, stores, context, handlers, `$effect`, `{@attach}`, `onMount`, async continuations, `load`, navigation, and forms into bounded tla-ts models. Action names and `if` conditions come from the source. `await` / `.then` split into start and resolve so the checker can interleave teardown or an edit. A callback the parent only passes to a child is edited through that child's handler, so a source edit gate stays in the model. Observer fields (`inflight`, `late`, `stale`, `halfApply`) exist only so the four invariants can read a bad event: `noLateAfterDestroy`, `noStaleOverwrite`, `noStaleNavApply`, `noHalfAppliedForm`. Bounds are `maxGen`, `maxInflight`, and `maxNav`. A `for-of` model unrolls the first two items. An async `$effect`, `{@attach}`, or `onMount` callback does not run the cleanup function it returns. If extract or the tla-ts check fails, `verify` reports that failure. Runtime confirmation still decides `CONFIRMED_BUG`. Reports include `engine` and a short trace for tla-ts hits. Checker docs: [tla-ts llms.txt](https://tla-ts.com/llms.txt). Lifecycle APIs: [Svelte `{@attach}`](https://svelte.dev/docs/svelte/@attach), [Svelte `$effect`](https://svelte.dev/docs/svelte/$effect), [Svelte `onMount`](https://svelte.dev/docs/svelte/svelte#onMount), [Kit `load`](https://svelte.dev/docs/kit/load).

Verdicts: `CONFIRMED_BUG` (runtime-proven only), `NEEDS_RUNTIME_CHECK`, `FALSE_POSITIVE_RULED_OUT`, `VERIFIED_AT_BOUNDS`, `OUT_OF_SCOPE`.

## Coverage at a glance

20 model families: core reactivity, Svelte 5 extras (`state-raw`, `props`, `on-destroy`, `context`, `attach`, `stale-async-write`, `reactive-builtins`, `module-state`, `ssr`), and five SvelteKit families. Async class reframe: [docs/reframe-async-classes.md](docs/reframe-async-classes.md).

Out of scope: async runes / experimental Async Svelte, transitions, Remote Functions, and full Kit adapter hosting.

## Develop

```sh
bun install
bun run ci
```

`bun test` needs `--conditions=browser`. The `test` script passes that flag. `bun run ci` stays self-contained on the pinned runtime; core maintainers use the `conformance` CLI against a local path without requiring `bun test`.

Java, TLC, and `tla2tools` are rejected. Primary checker: [everystate](https://github.com/mattzcarey/everystate). Tests cross-check with [tla](https://www.npmjs.com/package/tla).

Reframe: [docs/reframe.md](docs/reframe.md). Public audit summary: [docs/audit.md](docs/audit.md).

## Sources

- [kitten/react-tla](https://github.com/kitten/react-tla)
- [aidenybai/tla-ts](https://github.com/aidenybai/tla-ts)
- [tla-ts llms.txt](https://tla-ts.com/llms.txt)
- [mattzcarey/everystate](https://github.com/mattzcarey/everystate)
- [Svelte 5 docs](https://svelte.dev/docs/svelte), pinned to `svelte@5.59.2`
- [SvelteKit docs](https://svelte.dev/docs/kit), pinned to `@sveltejs/kit@2.70.4`
- [Svelte `{@attach}`](https://svelte.dev/docs/svelte/@attach)
- [Kit `load`](https://svelte.dev/docs/kit/load)
