import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';

function run(args: string[]) {
  return spawnSync('bun', ['src/cli.ts', ...args], {
    encoding: 'utf8',
    cwd: process.cwd()
  });
}

describe('cli', () => {
  it('prints help and the skill path', () => {
    const result = run(['help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('skills/svelte-tla/SKILL.md');
    expect(result.stdout).toContain('explain');
    expect(result.stdout).toContain('verify --repo');
    expect(result.stdout).toContain('conformance');
    expect(result.stdout).toContain('skill');
  });

  it('prints the skill path and first lines', () => {
    const skill = run(['skill']);
    expect(skill.status).toBe(0);
    const lines = skill.stdout.trimEnd().split('\n');
    const pathLine = lines[0] ?? '';
    expect(pathLine.startsWith('/')).toBe(true);
    expect(pathLine).toContain('skills/svelte-tla/SKILL.md');
    expect(lines.slice(1).join('\n')).toContain('name: svelte-tla');
    const pathOnly = run(['--skill-path']);
    expect(pathOnly.status).toBe(0);
    expect(pathOnly.stdout.trim()).toBe(pathLine);
    const skillPathOnly = run(['skill', '--skill-path']);
    expect(skillPathOnly.status).toBe(0);
    expect(skillPathOnly.stdout.trim()).toBe(pathLine);
  });

  it('verifies a repo and can emit JSON findings', () => {
    const dir = mkdtempSync(join(tmpdir(), 'svelte-tla-verify-cli-'));
    writeFileSync(
      join(dir, 'Cycle.svelte'),
      `<script>
  let n = $state(0);
  $effect(() => {
    n = n + 1;
  });
</script>`
    );
    const human = spawnSync('bun', ['--conditions=browser', 'src/cli.ts', 'verify', '--repo', dir], {
      encoding: 'utf8',
      cwd: process.cwd()
    });
    expect(human.status).toBe(1);
    expect(human.stdout).toContain('Cycle.svelte:');
    expect(human.stdout).toContain('effect-cycle');
    expect(human.stdout).toContain('CONFIRMED_BUG');
    const json = spawnSync('bun', ['--conditions=browser', 'src/cli.ts', 'verify', '--repo', dir, '--json'], {
      encoding: 'utf8',
      cwd: process.cwd()
    });
    expect(json.status).toBe(1);
    const parsed = JSON.parse(json.stdout) as {
      findings: Array<{ hazard: string }>;
      exit: number;
      filesScanned: number;
    };
    expect(Object.keys(parsed).sort()).toEqual(['exit', 'filesScanned', 'findings']);
    expect(parsed.exit).toBe(1);
    expect(parsed.filesScanned).toBeGreaterThan(0);
    expect(parsed.findings.some((finding) => finding.hazard === 'effect-cycle')).toBe(true);
  });

  it('keeps --json stdout parseable when a component logs on mount', () => {
    const dir = mkdtempSync(join(tmpdir(), 'svelte-tla-verify-log-'));
    writeFileSync(
      join(dir, 'Noisy.svelte'),
      `<script>
  console.log('mount noise');
  let n = $state(0);
</script>
<p>{n}</p>`
    );
    const json = spawnSync(
      'bun',
      ['--conditions=browser', 'src/cli.ts', 'verify', '--repo', dir, '--json'],
      { encoding: 'utf8', cwd: process.cwd() }
    );
    expect(json.status).toBe(0);
    const parsed = JSON.parse(json.stdout) as { findings: unknown[]; exit: number; filesScanned: number };
    expect(parsed.exit).toBe(0);
    expect(parsed.filesScanned).toBe(1);
    expect(Array.isArray(parsed.findings)).toBe(true);
  });

  it('rejects unknown verify and conformance flags', () => {
    const verify = spawnSync(
      'bun',
      ['--conditions=browser', 'src/cli.ts', 'verify', '--repo', '.', '--wat'],
      { encoding: 'utf8', cwd: process.cwd() }
    );
    expect(verify.status).toBe(1);
    expect(verify.stderr).toContain('unknown flag --wat');
    const conformance = spawnSync(
      'bun',
      ['--conditions=browser', 'src/cli.ts', 'conformance', '--only', 'state', '--seed', '1', '--wat'],
      { encoding: 'utf8', cwd: process.cwd() }
    );
    expect(conformance.status).toBe(1);
    expect(conformance.stderr).toContain('unknown flag --wat');
  });

  it('emits stable conformance --json keys and exit 0', () => {
    const json = spawnSync(
      'bun',
      ['--conditions=browser', 'src/cli.ts', 'conformance', '--only', 'state', '--seed', '1', '--json'],
      { encoding: 'utf8', cwd: process.cwd() }
    );
    expect(json.status).toBe(0);
    const parsed = JSON.parse(json.stdout) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      'exit',
      'failures',
      'families',
      'fuzzOk',
      'kit',
      'modelOk',
      'seeds',
      'svelte'
    ]);
    expect(parsed.exit).toBe(0);
    expect(parsed.families).toEqual(['state']);
    expect(parsed.seeds).toEqual([1]);
  });

  it('lists families', () => {
    const result = run(['list']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('state:');
    expect(result.stdout).toContain('create-subscriber:');
    expect(result.stdout).toContain('on-mount:');
    expect(result.stdout).toContain('kit-load:');
    expect(result.stdout).toContain('kit-control-flow:');
  });

  it('finds a family by API name', () => {
    const result = run(['find', '$effect']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('effect');
  });

  it('explains $state', () => {
    const result = run(['explain', '$state']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('state');
    expect(result.stdout).toContain('CleanSeesValue');
  });

  it('explains kit keys', () => {
    const redirect = run(['explain', 'redirect']);
    expect(redirect.status).toBe(0);
    expect(redirect.stdout).toContain('kit-control-flow');
    const goto = run(['explain', 'goto']);
    expect(goto.status).toBe(0);
    expect(goto.stdout).toContain('kit-navigate');
    const depends = run(['explain', 'depends']);
    expect(depends.status).toBe(0);
    expect(depends.stdout).toContain('kit-load');
  });

  it('checks one family', () => {
    const result = run(['check', '--only', 'untrack']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('untrack: ok');
  });

  it('prints a Svelte-word conform mismatch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'svelte-tla-trace-'));
    const trace = join(dir, 'bad.jsonl');
    writeFileSync(
      trace,
      [
        JSON.stringify({
          state: {
            value: 0,
            pending: false,
            effectRuns: 0,
            seen: -2,
            flushes: 0,
            writes: 0,
            justFlushed: false,
            nanWrites: 0,
            nanSeen: 0,
            seenWrites: 0
          }
        }),
        JSON.stringify({
          action: 'Write',
          state: {
            value: 1,
            pending: true,
            effectRuns: 1,
            seen: 0,
            flushes: 0,
            writes: 1,
            justFlushed: false,
            nanWrites: 0,
            nanSeen: 0,
            seenWrites: 0
          }
        })
      ].join('\n') + '\n'
    );
    const result = run(['conform', 'state', '--trace', trace]);
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('conform mismatch');
    expect(result.stdout).toContain('write $state');
  });
});
