import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolvePackageFile } from '../models.ts';

export function writeContextShim(): string {
  const dir = join(tmpdir(), 'svelte-tla-shim');
  mkdirSync(dir, { recursive: true });
  const actual = pathToFileURL(resolvePackageFile('svelte', 'src', 'index-client.js')).href;
  const file = join(dir, 'svelte-context-shim.js');
  writeFileSync(
    file,
    `import * as actual from ${JSON.stringify(actual)};

function deepStub() {
  const store = new Set();
  const fn = function () {};
  return new Proxy(fn, {
    apply() {
      const value = deepStub();
      return new Proxy(value, {
        get(target, prop, recv) {
          if (prop === 'then') {
            return (onFulfilled, onRejected) => Promise.resolve(target).then(onFulfilled, onRejected);
          }
          return Reflect.get(target, prop, recv);
        }
      });
    },
    construct() { return deepStub(); },
    get(_t, prop) {
      if (prop === 'then' || prop === '__esModule') return undefined;
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === Symbol.iterator) return store[Symbol.iterator].bind(store);
      if (prop === Symbol.asyncIterator) return async function* () {};
      if (prop === 'toString') return () => '';
      if (prop === 'valueOf') return () => 0;
      if (prop === 'length' || prop === 'duration') return store.size;
      if (prop === 'width' || prop === 'height') return 0;
      if (prop === 'add') return (value) => { store.add(value); return deepStub(); };
      if (prop === 'delete') return (value) => store.delete(value);
      if (prop === 'has') return (value) => store.has(value);
      if (prop === 'clear') return () => { store.clear(); };
      if (prop === 'forEach') return (cb) => { store.forEach((value) => cb(value, value, deepStub())); };
      if (prop === 'get') return () => deepStub();
      if (prop === 'set') return () => deepStub();
      if (prop === 'keys' || prop === 'values' || prop === 'entries') return () => store[prop]();
      if (prop === 'fromArray') return () => deepStub();
      if (prop === 'subscribe') return (run) => { try { run(deepStub()); } catch {} return () => {}; };
      if (prop === 'update') return (fn) => { try { fn(deepStub()); } catch {} };
      if (typeof prop === 'symbol') return undefined;
      return deepStub();
    },
    has() { return true; }
  });
}

export function getContext(key) {
  const value = actual.getContext(key);
  return value === undefined ? deepStub() : value;
}

export function hasContext(_key) {
  return true;
}

export function setContext(key, value) {
  return actual.setContext(key, value);
}

export function getAllContexts() {
  return actual.getAllContexts();
}

export function createContext() {
  const key = {};
  return [
    () => getContext(key),
    (value) => setContext(key, value),
    () => hasContext(key)
  ];
}

export const {
  mount,
  unmount,
  hydrate,
  flushSync,
  settled,
  tick,
  untrack,
  onMount,
  onDestroy,
  beforeUpdate,
  afterUpdate,
  createEventDispatcher,
  createRawSnippet,
  hydrate_next,
  fork,
  boundary,
  getAbortSignal
} = actual;

export default actual;
`
  );
  return pathToFileURL(file).href;
}
