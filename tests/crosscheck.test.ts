import { describe, expect, it } from 'bun:test';
import { check } from 'everystate';
import { check as tlaCheck } from 'tla';
import { loadConfig, loadFamilies, loadModules } from '../src/models.ts';

describe('crosscheck', () => {
  it('everystate and tla agree and report distinct states', async () => {
    const rows: Array<{
      family: string;
      everystate: string;
      tla: string;
      everystateDistinct: number;
      tlaDistinct: number;
    }> = [];
    for (const family of loadFamilies()) {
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
      rows.push({
        family: family.id,
        everystate: result.status,
        tla: tla.status,
        everystateDistinct: result.distinct,
        tlaDistinct: tla.distinctStates
      });
    }
    console.log('crosscheck distinct states');
    for (const row of rows) {
      console.log(
        `${row.family}: everystate=${row.everystate} distinct=${row.everystateDistinct} tla=${row.tla} distinct=${row.tlaDistinct}`
      );
    }
    expect(rows.length).toBe(loadFamilies().length);
    expect(rows.map((row) => row.family)).toEqual(expect.arrayContaining([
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
    ]));
    for (const row of rows) {
      expect(row.everystateDistinct).toBe(row.tlaDistinct);
    }
  });
});
