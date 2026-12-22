import { describe, expect, it } from 'bun:test';
import { check as tlaCheck } from 'tla';
import { checkFamily } from '../src/checker.ts';
import { loadConfig, loadFamilies, loadModules } from '../src/models.ts';

describe('models', () => {
  for (const family of loadFamilies()) {
    it(`everystate check passes for ${family.id}`, () => {
      const verdict = checkFamily(family);
      expect(verdict).toEqual({ status: 'ok', exit: 0 });
    });

    it(`tla check passes for ${family.id}`, async () => {
      const source = loadModules(family)[family.module];
      if (source === undefined) throw new Error(`missing ${family.module}`);
      const result = await tlaCheck({
        source,
        config: loadConfig(family),
        onPrint: () => {}
      });
      expect(result.status).toBe('success');
    });
  }
});
