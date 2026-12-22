import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

function run(args: string[]) {
  return spawnSync('node', ['--import', 'tsx', 'src/cli.ts', ...args], {
    encoding: 'utf8',
    cwd: process.cwd()
  });
}

describe('cli', () => {
  it('prints help and the skill path', () => {
    const result = run(['help']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('skills/svelte-tla/SKILL.md');
  });

  it('lists families', () => {
    const result = run(['list']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('state:');
    expect(result.stdout).toContain('create-subscriber:');
  });

  it('checks one family', () => {
    const result = run(['check', '--only', 'untrack']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('untrack: ok');
  });
});
