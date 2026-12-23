export function deepProps(): Record<string, unknown> {
  const cache = new Map<string | symbol, unknown>();
  const make = (): unknown => {
    const fn = function () {};
    return new Proxy(fn, {
      apply() {
        return make();
      },
      construct() {
        return make() as object;
      },
      get(_target, prop) {
        if (prop === 'then' || prop === '__esModule') return undefined;
        if (prop === Symbol.toPrimitive) return () => 0;
        if (prop === Symbol.iterator) return function* () {};
        if (prop === Symbol.asyncIterator) return async function* () {};
        if (prop === 'toString') return () => '';
        if (prop === 'valueOf') return () => 0;
        if (prop === 'length' || prop === 'size' || prop === 'duration' || prop === 'width' || prop === 'height') {
          return 0;
        }
        if (typeof prop === 'symbol') return undefined;
        const key = String(prop);
        let value = cache.get(key);
        if (value === undefined) {
          value = make();
          cache.set(key, value);
        }
        return value;
      },
      has() {
        return true;
      }
    });
  };
  return make() as Record<string, unknown>;
}

export function isMissingPropError(message: string): boolean {
  return (
    /undefined is not an object/i.test(message) ||
    /Cannot read propert/i.test(message) ||
    /Cannot destructure/i.test(message) ||
    /is not a function/i.test(message) ||
    /null is not an object/i.test(message) ||
    /reading '.*' of undefined/i.test(message) ||
    /reading '.*' of null/i.test(message)
  );
}
