import { describe, expect, it } from 'bun:test';
import { conformFamilyId } from '../src/checker.ts';
import { loadSvelte } from '../src/harness/runtime.ts';
import { scenarios } from '../src/harness/scenarios.ts';

describe('conformance', () => {
  it('loads the browser client runtime', async () => {
    const svelte = await loadSvelte();
    expect(svelte.flushSync.toString()).not.toBe('() => {}');
  });

  for (const scenario of scenarios) {
    it(`${scenario.id} conforms to ${scenario.family}`, async () => {
      const trace = await scenario.run();
      expect(trace.length).toBeGreaterThan(1);
      const verdict = conformFamilyId(scenario.family, trace);
      expect(verdict).toEqual({ status: 'ok', exit: 0 });
    });
  }
});
