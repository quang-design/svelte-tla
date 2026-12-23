# svelte-tla 0.6.0 core-readiness evidence

Goal: expanded official + popular Svelte 5 sweep, agent-ready packaging (`llms.txt`, `AGENTS.md`, skill CLI), zero false confirms, private ship to `main`.

Pins: `svelte@5.59.2`, `@sveltejs/kit@2.70.4`.

Specs cited: [llmstxt.org](https://llmstxt.org/), [agents.md](https://agents.md/), [Agent Skills](https://agentskills.io/specification). Svelte contracts: [Svelte 5 docs](https://svelte.dev/docs/svelte), [SvelteKit docs](https://svelte.dev/docs/kit).

## Expanded sweep (gitignored `evals/repos/`)

Full machine table: [audit-060-sweep.json](audit-060-sweep.json).

| repo | SHA | files | C | N | FP | crash |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| sveltejs/svelte | `27792bd…` | 7190 | 0 | 12 | 64 | no |
| sveltejs/kit | `6117697…` | 1777 | 0 | 14 | 0 | no |
| sveltejs/svelte.dev | `5e1b24d…` | 732 | 0 | 3 | 14 | no |
| sveltejs/cli | `88899ec…` | 131 | 0 | 1 | 0 | no |
| sveltejs/ai-tools (MCP) | `32e081d…` | 13 | 0 | 0 | 0 | no |
| sveltejs/vite-plugin-svelte | `d53433c…` | 126 | 0 | 0 | 0 | no |
| sveltejs/language-tools | `c704f53…` | 968 | 0 | 0 | 0 | no |
| flowbite-svelte | `85f20a0…` | 1348 | 0 | 11 | 6 | no |
| svelte-dnd-action | `6a67e9c…` | 4 | 0 | 0 | 0 | no |
| svelte-ux | `7172294…` | 290 | 0 | 0 | 0 | no |
| lucide `packages/svelte` | `92e9f31…` | 6 | 0 | 0 | 0 | no |
| open-webui | `8f8ff29…` | 1005 | 0 | 9 | 1 | no |
| shadcn-svelte | `bca34ee…` | 2258 | 1 | 1 | 5 | no |

`svelte-tla conformance --svelte-path evals/repos/svelte/packages/svelte --seed 1` → ok (`packages/svelte@5.63.0`).

## Confirmed real bugs (0 false confirms)

Only the existing **shadcn-svelte** hit:

- File: `docs/src/lib/registry/examples/create/elevenlabs/live-waveform.svelte:204`
- SHA: `bca34ee5996de4a66df8be376961b09a1d95cdb2`
- Hazard: `effect-async-no-cancel`
- Evidence: unmount before `getUserMedia` resolve → `stopCalls=0`, late callbacks; control stop path `stopCalls=1`
- Citation: async cleanup-after-await family (`svelte@5.59.2` `src/index-client.js:101`)

No new real bugs on official `sveltejs/*` or the popular set. Kit/Svelte NEEDS are overwhelmingly intentional test fixtures. flowbite / cli NEEDS remain undecidable without fuller mount harnesses (same class as 0.4.0 triage).

### False confirm caught and fixed

open-webui `src/routes/+layout.svelte:109` async `beforeNavigate` that **never calls `cancel()`** (version-reload via `location.href`) was briefly confirmed. Confirmer now requires a `cancel(` call before promoting `CONFIRMED_BUG`; without it → `FALSE_POSITIVE_RULED_OUT`. Test: `rules out async beforeNavigate that never calls cancel`.

## Agent-ready (0.6.0)

- `llms.txt` — [llmstxt.org](https://llmstxt.org/); in `package.json` `files`
- `AGENTS.md` — [agents.md](https://agents.md/); in `files`
- `skills/svelte-tla/SKILL.md` — [Agent Skills](https://agentskills.io/specification); `svelte-tla skill` / `--skill-path`
- README copy-paste prompts for verify + conformance
- `--json` keys: verify `{findings,exit,filesScanned}`; conformance `{svelte,kit,seeds,families,modelOk,fuzzOk,failures,exit}`
- User-code mounts silence `console.log` at the mount boundary so CLI stdout stays the report channel
- Unknown CLI flags exit `1`

## Packaging smoke

Bun 1.5.0 + Node ≥22 tarball: `help`, `skill`, `conformance --only state --seed 1`, `verify --json` (fixture), packed `llms.txt` / `AGENTS.md` / `SKILL.md` present.
