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
  });

  it('lists families', () => {
    const result = run(['list']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('state:');
    expect(result.stdout).toContain('create-subscriber:');
    expect(result.stdout).toContain('on-mount:');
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
