import { describe, expect, it } from 'bun:test';
import { checkFamilyId, rejectJavaChecker } from '../src/checker.ts';
import { loadFamilies } from '../src/models.ts';

describe('checker', () => {
  it('loads registered families', () => {
    expect(loadFamilies().map((family) => family.id)).toEqual([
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
      'stale-async-write',
      'reactive-builtins',
      'module-state',
      'ssr',
      'kit-load',
      'kit-ssr-isolation',
      'kit-navigate',
      'kit-forms',
      'kit-control-flow'
    ]);
  });

  it('rejects java, tlc, and tla2tools', () => {
    expect(() => rejectJavaChecker('java')).toThrow(/rejected/);
    expect(() => rejectJavaChecker('tlc')).toThrow(/rejected/);
    expect(() => rejectJavaChecker('/usr/bin/tla2tools')).toThrow(/rejected/);
    expect(() => rejectJavaChecker('everystate')).not.toThrow();
  });

  it('throws when TLA_CHECKER names TLC', () => {
    const previous = process.env.TLA_CHECKER;
    process.env.TLA_CHECKER = 'tlc';
    try {
      expect(() => checkFamilyId('state')).toThrow(/rejected/);
    } finally {
      if (previous === undefined) delete process.env.TLA_CHECKER;
      else process.env.TLA_CHECKER = previous;
    }
  });
});
