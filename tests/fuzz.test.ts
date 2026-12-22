import { describe, expect, it } from 'bun:test';
import { fuzzFamilies } from '../src/harness/fuzz.ts';

const SEEDS = [1, 2, 3, 7, 11];

describe('fuzz', () => {
  it('random svelte traces conform across seeds', async () => {
    const results = await fuzzFamilies(SEEDS, 10);
    const failed = results.filter((result) => result.verdict.status !== 'ok');
    if (failed.length > 0) {
      const first = failed[0]!;
      throw new Error(
        `${first.family} seed ${first.seed} ${first.verdict.status} ${first.verdict.name ?? ''} ${first.verdict.message ?? ''}`
      );
    }
    const families = new Set(results.map((result) => result.family));
    for (const id of [
      'state',
      'derived',
      'effect',
      'untrack',
      'create-subscriber',
      'on-mount',
      'state-raw',
      'props',
      'on-destroy',
      'context',
      'attach',
      'reactive-builtins',
      'module-state',
      'ssr',
      'kit-load',
      'kit-ssr-isolation',
      'kit-navigate',
      'kit-forms',
      'kit-control-flow'
    ]) {
      expect(families.has(id)).toBe(true);
    }
    expect(results.length).toBe(SEEDS.length * families.size);
    expect(results.every((result) => result.ops > 0)).toBe(true);
    const ops = results.reduce((sum, result) => sum + result.ops, 0);
    expect(ops).toBeGreaterThan(SEEDS.length);
  });
});
