import { describe, expect, it } from 'bun:test';
import { checkMutant, loadMutants } from '../src/harness/mutate.ts';
import { loadFamilies } from '../src/models.ts';

describe('mutants', () => {
  for (const family of loadFamilies()) {
    const mutants = loadMutants(family.id);
    it(`${family.id} has mutants`, () => {
      expect(mutants.length).toBeGreaterThan(0);
    });
    it(`${family.id} covers every cfg invariant`, () => {
      const named = new Set(mutants.map((mutant) => mutant.invariant));
      expect(family.invariants.filter((name) => !named.has(name))).toEqual([]);
    });
    for (const mutant of mutants) {
      it(`${family.id} mutant breaks ${mutant.invariant}`, () => {
        const verdict = checkMutant(family.id, mutant);
        expect(verdict.status).toBe('invariant');
        expect(verdict.exit).toBe(12);
        expect(verdict.name).toBe(mutant.invariant);
      });
    }
  }
});
