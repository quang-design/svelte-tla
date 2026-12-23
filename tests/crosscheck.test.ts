import { describe, expect, it } from 'bun:test';
import { check } from 'everystate';
import { check as tlaCheck } from 'tla';
import { loadConfig, loadFamilies, loadModules } from '../src/models.ts';

const CROSSCHECK_TIMEOUT_MS = 30_000;

describe('crosscheck', () => {
  for (const family of loadFamilies()) {
    it(
      `${family.id} everystate and tla agree on distinct states`,
      async () => {
        const { result } = check({
          root: family.module,
          modules: loadModules(family),
          config: loadConfig(family)
        });
        const source = loadModules(family)[family.module];
        if (source === undefined) throw new Error(`missing ${family.module}`);
        const tla = await tlaCheck({
          source,
          config: loadConfig(family),
          onPrint: () => {}
        });
        const everystatePass = result.status === 'ok';
        const tlaPass = tla.status === 'success';
        expect(everystatePass).toBe(tlaPass);
        expect(everystatePass).toBe(true);
        expect(result.distinct).toBeGreaterThan(0);
        expect(tla.distinctStates).toBeGreaterThan(0);
        expect(result.distinct).toBe(tla.distinctStates);
        console.log(
          `${family.id}: everystate=${result.status} distinct=${result.distinct} tla=${tla.status} distinct=${tla.distinctStates}`
        );
      },
      CROSSCHECK_TIMEOUT_MS
    );
  }
});
