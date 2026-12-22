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
    expect(results.length).toBe(SEEDS.length * 6);
    expect(results.every((result) => result.ops > 0)).toBe(true);
    const ops = results.reduce((sum, result) => sum + result.ops, 0);
    expect(ops).toBeGreaterThan(SEEDS.length);
  });
});
