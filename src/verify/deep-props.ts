export function deepProps(): Record<string, unknown> {
  const make = (): unknown => {
    const cache = new Map<string | symbol, unknown>();
    const store = new Set<unknown>();
    const fn = function () {};
    return new Proxy(fn, {
      apply(_target, _thisArg, args) {
        const el = (Array.isArray(args) ? args : []).find(
          (item): item is Element =>
            Boolean(item) && typeof item === 'object' && 'nodeType' in item && (item as Element).nodeType === 1
        );
        if (el) {
          let live = true;
          let frame = 0;
          const tick = () => {
            if (!live) return;
            try {
              el.setAttribute('data-svelte-tla-raf', '1');
            } catch {
              live = false;
              return;
            }
            frame = requestAnimationFrame(tick);
          };
          frame = requestAnimationFrame(tick);
          return () => {
            live = false;
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
          };
        }
        const value = make();
        return new Proxy(value as object, {
          get(target, prop, recv) {
            if (prop === 'then') {
              return (onFulfilled?: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) =>
                Promise.resolve(target).then(onFulfilled, onRejected);
            }
            return Reflect.get(target, prop, recv);
          }
        });
      },
      construct() {
        return make() as object;
      },
      get(_target, prop) {
        if (prop === 'then' || prop === '__esModule') return undefined;
        if (prop === Symbol.toPrimitive) return () => 0;
        if (prop === Symbol.iterator) return store[Symbol.iterator].bind(store);
        if (prop === Symbol.asyncIterator) return async function* () {};
        if (prop === 'toString') return () => '';
        if (prop === 'valueOf') return () => 0;
        if (prop === 'length' || prop === 'duration') {
          return store.size;
        }
        if (prop === 'width' || prop === 'height') {
          return 0;
        }
        if (prop === 'add') {
          return (value: unknown) => {
            store.add(value);
            return make();
          };
        }
        if (prop === 'delete') {
          return (value: unknown) => store.delete(value);
        }
        if (prop === 'has') {
          return (value: unknown) => store.has(value);
        }
        if (prop === 'clear') {
          return () => {
            store.clear();
          };
        }
        if (prop === 'forEach') {
          return (cb: (value: unknown, key: unknown, self: unknown) => void) => {
            store.forEach((value) => cb(value, value, make()));
          };
        }
        if (prop === 'get') {
          return (_key: unknown) => make();
        }
        if (prop === 'set') {
          return (_key: unknown, _value: unknown) => make();
        }
        if (prop === 'keys' || prop === 'values' || prop === 'entries') {
          return () => store[prop as 'keys' | 'values' | 'entries']();
        }
        if (prop === 'fromArray') {
          return (_values: unknown) => make();
        }
        if (prop === 'subscribe') {
          return (run: (value: unknown) => void) => {
            try {
              run(make());
            } catch {
              /* optional */
            }
            return () => {};
          };
        }
        if (prop === 'update') {
          return (fn: (value: unknown) => unknown) => {
            try {
              fn(make());
            } catch {
              /* optional */
            }
          };
        }
        if (typeof prop === 'symbol') return undefined;
        const key = String(prop);
        if (!cache.has(key)) cache.set(key, make());
        return cache.get(key);
      },
      has() {
        return true;
      },
      set(_target, prop, value) {
        if (typeof prop === 'symbol') return false;
        cache.set(String(prop), value);
        return true;
      },
      defineProperty() {
        return true;
      }
    });
  };
  return make() as Record<string, unknown>;
}

export function withPropOverlays(
  base: Record<string, unknown>,
  overlays: Record<string, unknown>
): Record<string, unknown> {
  return new Proxy(overlays, {
    get(target, prop, recv) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, recv);
      if (Object.prototype.hasOwnProperty.call(target, prop)) return target[prop as string];
      return base[prop as string];
    },
    has() {
      return true;
    },
    set(target, prop, value) {
      if (typeof prop === 'symbol') return false;
      target[prop as string] = value;
      return true;
    }
  }) as Record<string, unknown>;
}

export function fallbackContextMap(): Map<unknown, unknown> {
  const map = new Map<unknown, unknown>();
  const cache = new Map<unknown, unknown>();
  const originalGet = map.get.bind(map);
  const originalHas = map.has.bind(map);
  map.get = ((key: unknown) => {
    if (originalHas(key)) return originalGet(key);
    let value = cache.get(key);
    if (value === undefined) {
      value = deepProps();
      cache.set(key, value);
    }
    return value;
  }) as Map<unknown, unknown>['get'];
  map.has = ((_key: unknown) => true) as Map<unknown, unknown>['has'];
  return map;
}

export function isMissingPropError(message: string): boolean {
  return (
    /undefined is not an object/i.test(message) ||
    /Cannot read propert/i.test(message) ||
    /Cannot destructure/i.test(message) ||
    /is not a function/i.test(message) ||
    /null is not an object/i.test(message) ||
    /reading '.*' of undefined/i.test(message) ||
    /reading '.*' of null/i.test(message) ||
    /can only be used in a child component/i.test(message) ||
    /must be inside/i.test(message) ||
    /No cache found/i.test(message) ||
    /Context ".*" not found/i.test(message)
  );
}
