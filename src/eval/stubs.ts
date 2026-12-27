export const ICON_SVELTE = `<script>
  let { class: className = '', ...rest } = $props();
</script>
<svg class={className} {...rest}></svg>
`;

export const EMPTY_SVELTE = `<script>
  let { children, ...rest } = $props();
</script>
<div {...rest}>{@render children?.()}</div>
`;

export const CLSX = `export function clsx(...args) {
  const out = [];
  for (const arg of args.flat(Infinity)) {
    if (!arg) continue;
    if (typeof arg === 'string' || typeof arg === 'number') out.push(String(arg));
    else if (Array.isArray(arg)) out.push(clsx(...arg));
    else if (typeof arg === 'object') {
      for (const [key, value] of Object.entries(arg)) if (value) out.push(key);
    }
  }
  return out.join(' ');
}
export default clsx;
`;

export const TWMERGE = `export function twMerge(...args) {
  return args.filter(Boolean).join(' ');
}
export default twMerge;
`;

export const TV = `export function tv() {
  const variant = () => '';
  variant.variant = variant;
  return variant;
}
`;

export const SONNER = `export const toast = { error() {}, success() {}, message() {} };
export default { toast };
`;

export const MODE = `export function toggleMode() {}
export function setMode() {}
export const mode = { current: 'light' };
`;

export const EMBLA = `export default function emblaCarouselSvelte(node) {
  const listeners = new Map();
  const api = {
    scrollPrev() {},
    scrollNext() {},
    scrollTo() {},
    selectedScrollSnap() { return 0; },
    canScrollNext() { return false; },
    canScrollPrev() { return false; },
    scrollSnapList() { return [0]; },
    on(name, fn) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    off(name, fn) {
      const list = listeners.get(name) ?? [];
      listeners.set(name, list.filter((item) => item !== fn));
      node.dispatchEvent(new CustomEvent('embla-off', { detail: name }));
    }
  };
  queueMicrotask(() => {
    node.dispatchEvent(new CustomEvent('emblaInit', { detail: api }));
  });
  return {
    update() {},
    destroy() {}
  };
}
`;

export const PATHS = `export function resolve(path) { return path; }
export const base = '';
export const assets = '';
`;

export const APP_STATE = `export const page = {
  url: new URL('https://example.test/'),
  data: {},
  params: {},
  route: { id: '/' },
  status: 200,
  error: null,
  form: null,
  subscribe(run) {
    run(this);
    return () => {};
  }
};
export const navigating = {
  current: null,
  subscribe(run) {
    run(null);
    return () => {};
  }
};
export const updated = {
  current: false,
  subscribe(run) {
    run(false);
    return () => {};
  },
  check: async () => false
};
`;

export const APP_ENV = `export const browser = typeof document !== 'undefined';
export const building = false;
export const dev = false;
export const version = 'eval';
export const prerendering = false;
`;

export const APP_SERVER = `function deepData() {
  const store = new Set();
  const fn = function () {};
  return new Proxy(fn, {
    apply() { return Promise.resolve(deepData()); },
    construct() { return deepData(); },
    get(_t, prop) {
      if (prop === 'then' || prop === '__esModule') return undefined;
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === Symbol.iterator) return store[Symbol.iterator].bind(store);
      if (prop === 'toString') return () => '';
      if (prop === 'valueOf') return () => 0;
      if (prop === 'length' || prop === 'size' || prop === 'width' || prop === 'height') return 0;
      if (prop === 'type') return 'Topology';
      if (prop === 'arcs') return [];
      if (prop === 'geometries') return [];
      if (prop === 'features') return [];
      if (prop === 'coordinates') return [];
      if (typeof prop === 'symbol') return undefined;
      return deepData();
    },
    has() { return true; }
  });
}
function remote(fn) {
  const run = async (arg) => {
    try {
      if (typeof fn === 'function') {
        const result = await fn(arg);
        if (result !== undefined && result !== null) return result;
      }
    } catch {
      /* network / filesystem unavailable in harness */
    }
    return deepData();
  };
  run.refresh = async () => deepData();
  run.set = () => {};
  run.withOverride = () => () => {};
  return run;
}
function pickFn(a, b) {
  return typeof a === 'function' ? a : b;
}
export function prerender(a, b) { return remote(pickFn(a, b)); }
export function query(a, b) { return remote(pickFn(a, b)); }
query.batch = (a, b) => remote(pickFn(a, b));
query.live = (a, b) => remote(pickFn(a, b));
export function command(a, b) { return remote(pickFn(a, b)); }
export function form(a, b) { return remote(pickFn(a, b)); }
export function getRequestEvent() {
  return {
    params: {},
    url: new URL('https://example.test/'),
    route: { id: '/' },
    fetch: async () => new Response(JSON.stringify({ type: 'Topology', objects: { countries: { type: 'GeometryCollection', geometries: [] }, states: { type: 'GeometryCollection', geometries: [] } }, arcs: [] }), { headers: { 'Content-Type': 'application/json' } }),
    locals: {},
    request: new Request('https://example.test/')
  };
}
export function read() { return new Response(''); }
export function requested() {
  const entries = [];
  entries.refreshAll = async () => {};
  entries.ignoreAll = async () => {};
  entries.reconnectAll = async () => {};
  return entries;
}
`;

export const APP_NAVIGATION = `export function beforeNavigate() {}
export function afterNavigate() {}
export function onNavigate() {}
export function goto() { return Promise.resolve(); }
export function invalidate() { return Promise.resolve(); }
export function invalidateAll() { return Promise.resolve(); }
export function refreshAll() { return Promise.resolve(); }
export function preloadCode() { return Promise.resolve(); }
export function preloadData() { return Promise.resolve(); }
export function pushState() {}
export function replaceState() {}
export function disableScrollHandling() {}
`;

export const ESM_ENV = `export const BROWSER = typeof window !== 'undefined';
export const DEV = false;
export const NODE = typeof window === 'undefined';
`;

export const BITS = `function part() { return {}; }
export const Dialog = { Root: part, Portal: part, Content: part, Overlay: part, Trigger: part, Close: part, Title: part, Description: part };
export const Avatar = { Root: part, Image: part, Fallback: part };
export const Separator = { Root: part };
export const Label = { Root: part };
`;

export const TOOLBELT = `import { untrack, tick } from 'svelte';
import { createAttachmentKey } from 'svelte/attachments';

const BoxSymbol = Symbol('box');
const isWritableSymbol = Symbol('is-writable');

export function box(initialValue) {
  let current = $state(initialValue);
  return {
    [BoxSymbol]: true,
    [isWritableSymbol]: true,
    get current() { return current; },
    set current(v) { current = v; }
  };
}

export function simpleBox(initialValue) {
  return box(initialValue);
}

export function boxWith(getter, setter) {
  const derived = $derived.by(getter);
  if (setter) {
    return {
      [BoxSymbol]: true,
      [isWritableSymbol]: true,
      get current() { return derived; },
      set current(v) { setter(v); }
    };
  }
  return {
    [BoxSymbol]: true,
    get current() { return getter(); }
  };
}

export function isBox(value) {
  return Boolean(value) && typeof value === 'object' && BoxSymbol in value;
}

export function isWritableBox(value) {
  return isBox(value) && isWritableSymbol in value;
}

export function boxFrom(value) {
  if (isBox(value)) return value;
  if (typeof value === 'function') return boxWith(value);
  return simpleBox(value);
}

box.from = boxFrom;
box.with = boxWith;
box.isBox = isBox;
box.isWritableBox = isWritableBox;

export function executeCallbacks(...callbacks) {
  return (...args) => {
    for (const callback of callbacks) {
      if (typeof callback === 'function') callback(...args);
    }
  };
}

function composeHandlers(...handlers) {
  return function (e) {
    for (const handler of handlers) {
      if (!handler) continue;
      if (e?.defaultPrevented) return;
      if (typeof handler === 'function') handler.call(this, e);
      else handler.current?.call(this, e);
    }
  };
}

export function cssToStyleObj(css) {
  const styleObj = {};
  if (!css || typeof css !== 'string') return styleObj;
  for (const part of css.split(';')) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name && value) styleObj[name] = value;
  }
  return styleObj;
}

export function styleToString(style = {}) {
  if (typeof style === 'string') return style;
  return Object.entries(style)
    .filter(([, value]) => value != null && value !== '')
    .map(([key, value]) => key + ':' + value)
    .join(';');
}

export const srOnlyStyles = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: '0',
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  borderWidth: '0'
};
export const srOnlyStylesString = styleToString(srOnlyStyles);

export function mergeProps(...args) {
  const result = { ...(args[0] ?? {}) };
  for (let i = 1; i < args.length; i++) {
    const props = args[i];
    if (!props) continue;
    for (const key of Object.keys(props)) {
      const a = result[key];
      const b = props[key];
      if (typeof a === 'function' && typeof b === 'function' && key.startsWith('on')) {
        result[key] = composeHandlers(a, b);
      } else if (typeof a === 'function' && typeof b === 'function') {
        result[key] = executeCallbacks(a, b);
      } else if (key === 'class') {
        result[key] = [a, b].flat().filter(Boolean).join(' ');
      } else if (key === 'style') {
        const left = typeof a === 'string' ? cssToStyleObj(a) : (a ?? {});
        const right = typeof b === 'string' ? cssToStyleObj(b) : (b ?? {});
        result[key] = { ...left, ...right };
      } else {
        result[key] = b !== undefined ? b : a;
      }
    }
  }
  if (typeof result.style === 'object') result.style = styleToString(result.style);
  if (result.hidden === false) delete result.hidden;
  if (result.disabled === false) delete result.disabled;
  return result;
}

export function attachRef(ref, onChange) {
  return {
    [createAttachmentKey()]: (node) => {
      if (isBox(ref)) {
        ref.current = node;
        untrack(() => onChange?.(node));
        return () => {
          if ('isConnected' in node && node.isConnected) return;
          ref.current = null;
          onChange?.(null);
        };
      }
      ref(node);
      untrack(() => onChange?.(node));
      return () => {
        if ('isConnected' in node && node.isConnected) return;
        ref(null);
        onChange?.(null);
      };
    }
  };
}

export function onDestroyEffect(fn) {
  $effect(() => {
    return () => { fn(); };
  });
}

export function onMountEffect(fn) {
  $effect(() => {
    return untrack(() => fn());
  });
}

export function afterTick(fn) {
  tick().then(fn);
}

export function afterSleep(ms, cb) {
  return setTimeout(cb, ms);
}

export function getDocument(node) {
  if (node?.nodeType === 9) return node;
  return node?.ownerDocument ?? document;
}

export function getWindow(node) {
  if (node?.nodeType === 9) return node.defaultView ?? window;
  if (node?.ownerDocument) return node.ownerDocument.defaultView ?? window;
  return window;
}

export function getActiveElement(rootNode) {
  let activeElement = rootNode?.activeElement;
  while (activeElement?.shadowRoot) {
    const el = activeElement.shadowRoot.activeElement;
    if (el === activeElement) break;
    activeElement = el;
  }
  return activeElement;
}

export function contains(parent, child) {
  if (!parent || !child) return false;
  return parent === child || Boolean(parent.contains?.(child));
}

export class DOMContext {
  element;
  root = $derived.by(() => {
    if (!this.element.current) return document;
    return this.element.current.getRootNode?.() ?? document;
  });
  constructor(element) {
    this.element = typeof element === 'function' ? boxWith(element) : element;
  }
  getDocument = () => getDocument(this.root);
  getWindow = () => this.getDocument().defaultView ?? window;
  getActiveElement = () => getActiveElement(this.root);
  isActiveElement = (node) => node === this.getActiveElement();
  getElementById(id) { return this.root.getElementById(id); }
  querySelector = (selector) => this.root?.querySelector(selector) ?? null;
  querySelectorAll = (selector) => this.root?.querySelectorAll(selector) ?? [];
  setTimeout = (callback, delay) => this.getWindow().setTimeout(callback, delay);
  clearTimeout = (timeoutId) => this.getWindow().clearTimeout(timeoutId);
}
`;

export const RUNED = `import { getContext, hasContext, setContext, untrack } from 'svelte';

export class Context {
  #name;
  #key;
  constructor(name) {
    this.#name = name;
    this.#key = Symbol(name);
  }
  get key() { return this.#key; }
  exists() { return hasContext(this.#key); }
  get() {
    const context = getContext(this.#key);
    if (context === undefined) throw new Error('Context "' + this.#name + '" not found');
    return context;
  }
  getOr(fallback) {
    const context = getContext(this.#key);
    return context === undefined ? fallback : context;
  }
  set(context) { return setContext(this.#key, context); }
}

export class PersistedState {
  #current;
  constructor(_key, value) { this.#current = value; }
  get current() { return this.#current; }
  set current(value) { this.#current = value; }
}

export class ElementSize {
  width = 0;
  height = 0;
  constructor() {}
}

export class Previous {
  #previousCallback = () => undefined;
  #previous = $derived.by(() => this.#previousCallback());
  constructor(getter, initialValue) {
    let actualPrevious = initialValue;
    this.#previousCallback = () => {
      try {
        return actualPrevious;
      } finally {
        actualPrevious = getter();
      }
    };
  }
  get current() { return this.#previous; }
}

export class IsMounted {
  #isMounted = $state(false);
  constructor() {
    $effect(() => {
      untrack(() => { this.#isMounted = true; });
      return () => { this.#isMounted = false; };
    });
  }
  get current() { return this.#isMounted; }
}

export function useDebounce(callback, wait = 250) {
  let timeout = null;
  const wrapped = (...args) => {
    const delay = typeof wait === 'function' ? wait() : wait;
    return new Promise((resolve, reject) => {
      if (timeout) clearTimeout(timeout);
      timeout = setTimeout(() => {
        try { resolve(callback(...args)); }
        catch (error) { reject(error); }
      }, delay ?? 250);
    });
  };
  wrapped.cancel = () => { if (timeout) clearTimeout(timeout); };
  wrapped.runScheduledNow = async () => {};
  wrapped.pending = false;
  return wrapped;
}

function readSource(source) {
  return Array.isArray(source) ? source.map((item) => item()) : source();
}

function runWatcher(source, effect, flush, options = {}) {
  const lazy = Boolean(options.lazy);
  let active = !lazy;
  let previous = Array.isArray(source) ? [] : undefined;
  const runner = () => {
    const values = readSource(source);
    if (!active) {
      active = true;
      previous = values;
      return;
    }
    const cleanup = untrack(() => effect(values, previous));
    previous = values;
    return cleanup;
  };
  if (flush === 'pre') $effect.pre(runner);
  else $effect(runner);
}

export function watch(source, effect, options) {
  runWatcher(source, effect, 'post', options);
}
watch.pre = function watchPre(source, effect, options) {
  runWatcher(source, effect, 'pre', options);
};

export function useEventListener() {}

export class Debounced {
  #getter;
  constructor(getter) {
    this.#getter = getter;
  }
  get current() {
    return typeof this.#getter === 'function' ? this.#getter() : this.#getter;
  }
}

export class AnimationFrames {
  constructor() {}
  get current() { return 0; }
}

export class StateHistory {
  log = [];
  current;
  constructor(getter) {
    this.current = typeof getter === 'function' ? getter() : getter;
  }
}
`;

export const FLOATING = `export async function computePosition() {
  return { x: 0, y: 0, placement: 'bottom', strategy: 'absolute', middlewareData: {} };
}
export function autoUpdate(_ref, _floating, update) {
  update?.();
  return () => {};
}
function middleware() { return {}; }
export const offset = middleware;
export const flip = middleware;
export const shift = middleware;
export const arrow = middleware;
export const hide = middleware;
export const size = middleware;
export const limitShift = middleware;
`;

export const TABBABLE = `function list(node) {
  if (!node?.querySelectorAll) return [];
  return [...node.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')];
}
export function tabbable(node) { return list(node); }
export function focusable(node) { return list(node); }
export function isTabbable() { return true; }
export function isFocusable() { return true; }
`;

export const DATES = `export class CalendarDate {
  constructor(year, month, day) {
    this.year = year; this.month = month; this.day = day;
  }
  toDate() { return new Date(this.year, this.month - 1, this.day); }
  compare(other) { return this.toDate() - other.toDate(); }
  add() { return this; }
  subtract() { return this; }
  set(values) { return Object.assign(new CalendarDate(this.year, this.month, this.day), values); }
  toString() { return this.year + '-' + String(this.month).padStart(2,'0') + '-' + String(this.day).padStart(2,'0'); }
}
export class CalendarDateTime extends CalendarDate {
  constructor(year, month, day, hour = 0, minute = 0, second = 0) {
    super(year, month, day);
    this.hour = hour; this.minute = minute; this.second = second;
  }
}
export class Time {
  constructor(hour = 0, minute = 0, second = 0) {
    this.hour = hour; this.minute = minute; this.second = second;
  }
}
export class ZonedDateTime extends CalendarDateTime {
  constructor(year, month, day, timeZone, hour = 0, minute = 0, second = 0) {
    super(year, month, day, hour, minute, second);
    this.timeZone = timeZone;
  }
}
export class DateFormatter {
  #fmt;
  constructor(locale, options) { this.#fmt = new Intl.DateTimeFormat(locale, options); }
  format(date) { return this.#fmt.format(date); }
  resolvedOptions() { return this.#fmt.resolvedOptions(); }
}
export function getLocalTimeZone() { return Intl.DateTimeFormat().resolvedOptions().timeZone; }
export function today() {
  const now = new Date();
  return new CalendarDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
export function toCalendarDate(value) {
  if (value instanceof CalendarDate) return value;
  return new CalendarDate(value.year, value.month, value.day);
}
export function isSameDay(a, b) { return a?.year === b?.year && a?.month === b?.month && a?.day === b?.day; }
export function isSameMonth(a, b) { return a?.year === b?.year && a?.month === b?.month; }
export function startOfMonth(value) { return new CalendarDate(value.year, value.month, 1); }
export function endOfMonth(value) { return new CalendarDate(value.year, value.month, 28); }
export function getDayOfWeek(value) { return value.toDate().getDay(); }
export function parseDate(value) {
  const [year, month, day] = String(value).split('-').map(Number);
  return new CalendarDate(year, month, day);
}
export function parseDateTime(value) { return parseDate(value); }
export function parseZonedDateTime(value) { return parseDate(value); }
export function toCalendar(value) { return value; }
`;

export const DEQUAL = `export function dequal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
export default dequal;
`;

export const LZ_STRING = `export function compressToEncodedURIComponent(value) { return String(value); }
export function decompressFromEncodedURIComponent(value) { return value; }
export default { compressToEncodedURIComponent, decompressFromEncodedURIComponent };
`;

export function lucideModule(iconHref: string): string {
  const names = [
    'Search',
    'X',
    'Flag',
    'Bomb',
    'Mail',
    'Sun',
    'Moon',
    'Menu',
    'House',
    'ThumbsUp',
    'MessageSquareQuote'
  ];
  return (
    `export { default } from '${iconHref}';\n` +
    names.map((name) => `export { default as ${name} } from '${iconHref}';`).join('\n') +
    '\n'
  );
}

export function bitsModule(emptyHref: string): string {
  const parts = [
    'Accordion',
    'AlertDialog',
    'Avatar',
    'Button',
    'Calendar',
    'Checkbox',
    'Collapsible',
    'Combobox',
    'Command',
    'ContextMenu',
    'Dialog',
    'DropdownMenu',
    'Input',
    'Label',
    'Menubar',
    'Pagination',
    'PinInput',
    'Popover',
    'RadioGroup',
    'Select',
    'Separator',
    'Slider',
    'Switch',
    'Tabs',
    'Toggle',
    'ToggleGroup',
    'Toolbar',
    'Tooltip',
    'LinkPreview'
  ];
  const body = parts
    .map(
      (name) =>
        `export const ${name} = { Root: Empty, Trigger: Empty, Content: Empty, Portal: Empty, Overlay: Empty, Item: Empty, Value: Empty, Thumb: Empty, Input: Empty };`
    )
    .join('\n');
  return `import Empty from '${emptyHref}';
${body}
export function useId() { return 'bits-stub'; }
export default { ${parts.join(', ')} };
`;
}

const STUB_RUNTIME = `function noop() {}
function collectionStub(kind, special) {
  const store = kind === 'map' ? new Map() : new Set();
  const self = {
    add(value) { store.add(value); return self; },
    delete(key) { return store.delete(key); },
    has(key) { return store.has(key); },
    clear() { store.clear(); },
    forEach(cb) { store.forEach((value, key) => cb(value, key, self)); },
    get(key) { return store instanceof Map ? store.get(key) : undefined; },
    set(key, value) { if (store instanceof Map) store.set(key, value); return self; },
    keys() { return store.keys(); },
    values() { return store.values(); },
    entries() { return store.entries(); },
    get size() { return store.size; },
    [Symbol.iterator]() { return store[Symbol.iterator](); }
  };
  return new Proxy(self, {
    get(target, prop, recv) {
      if (prop in target || typeof prop === 'symbol') return Reflect.get(target, prop, recv);
      return stubValue(String(prop), special);
    },
    has() { return true; }
  });
}
function deepStub(special) {
  const store = new Set();
  const fn = function () {};
  return new Proxy(fn, {
    apply(_t, _this, _args) {
      const value = deepStub(special);
      return new Proxy(value, {
        get(target, prop, recv) {
          if (prop === 'then') {
            return (onFulfilled, onRejected) => Promise.resolve(target).then(onFulfilled, onRejected);
          }
          return Reflect.get(target, prop, recv);
        }
      });
    },
    construct() {
      return deepStub(special);
    },
    get(_target, prop) {
      if (prop === 'then' || prop === '__esModule') return undefined;
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === Symbol.iterator) return store[Symbol.iterator].bind(store);
      if (prop === Symbol.asyncIterator) return async function* () {};
      if (prop === 'toString') return () => '';
      if (prop === 'valueOf') return () => 0;
      if (prop === 'length') return 0;
      if (prop === 'size') return store.size;
      if (prop === 'add') return (value) => { store.add(value); return deepStub(special); };
      if (prop === 'delete') return (value) => store.delete(value);
      if (prop === 'has') return (value) => store.has(value);
      if (prop === 'clear') return () => { store.clear(); };
      if (prop === 'forEach') return (cb) => { store.forEach((value) => cb(value, value, deepStub(special))); };
      if (prop === 'get') return () => deepStub(special);
      if (prop === 'set') return () => deepStub(special);
      if (prop === 'keys' || prop === 'values' || prop === 'entries') return () => store[prop]();
      if (prop === 'fromArray') return () => deepStub(special);
      if (prop === 'subscribe') return (run) => { try { run(deepStub(special)); } catch {} return () => {}; };
      if (prop === 'update') return (fn) => { try { fn(deepStub(special)); } catch {} };
      if (typeof prop === 'symbol') return undefined;
      return stubValue(String(prop), special);
    },
    has() { return true; },
    set() { return true; },
    defineProperty() { return true; }
  });
}
function stubValue(name, special) {
  if (special && Object.prototype.hasOwnProperty.call(special, name)) return special[name];
  if (name === 'then' || name === '__esModule') return undefined;
  if (/^[A-Z]/.test(name)) {
    const ctor = class {};
    return new Proxy(ctor, {
      construct(_target, args) {
        if (/Set$/.test(name)) return collectionStub('set', special);
        if (/Map$/.test(name)) return collectionStub('map', special);
        const instance = deepStub(special);
        for (const arg of args) {
          if (arg && typeof arg === 'object') {
            try { Object.assign(instance, arg); } catch { /* optional */ }
          }
        }
        return instance;
      },
      apply() { return deepStub(special); },
      get(target, prop, recv) {
        if (prop === 'prototype') return Reflect.get(target, prop, recv);
        if (prop in target || typeof prop === 'symbol') return Reflect.get(target, prop, recv);
        return stubValue(String(prop), special);
      }
    });
  }
  return deepStub(special);
}
function stubProxy(special) {
  return new Proxy(Empty, {
    get(_target, prop) {
      if (prop === 'default') return Empty;
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === Symbol.iterator) return function* () {};
      if (typeof prop === 'symbol') return undefined;
      return stubValue(String(prop), special);
    },
    apply() { return deepStub(special); },
    construct() { return deepStub(special); }
  });
}
`;

function uniqueExportNames(names: string[]): string[] {
  return [...new Set(names)].filter((name) => /^[A-Za-z_$][\w$]*$/.test(name) && name !== 'default');
}

export function namedStubModule(emptyHref: string, names: string[]): string {
  const unique = uniqueExportNames(names);
  const lines = [
    `import Empty from '${emptyHref}';`,
    STUB_RUNTIME,
    `const special = {};`,
    `const proxy = stubProxy(special);`,
    `export default proxy;`
  ];
  for (const name of unique) {
    lines.push(`export const ${name} = stubValue(${JSON.stringify(name)}, special);`);
  }
  return lines.join('\n') + '\n';
}

export function threeStubModule(emptyHref: string, names: string[]): string {
  const unique = uniqueExportNames(names).filter((name) => name !== 'REVISION');
  const lines = [
    `import Empty from '${emptyHref}';`,
    STUB_RUNTIME,
    `const special = { REVISION: '180' };`,
    `const proxy = stubProxy(special);`,
    `export default proxy;`,
    `export const REVISION = '180';`
  ];
  for (const name of unique) {
    lines.push(`export const ${name} = stubValue(${JSON.stringify(name)}, special);`);
  }
  return lines.join('\n') + '\n';
}

const RUNED_EXPORTS = new Set([
  'Context',
  'PersistedState',
  'ElementSize',
  'Previous',
  'IsMounted',
  'useDebounce',
  'watch',
  'useEventListener',
  'Debounced',
  'AnimationFrames',
  'StateHistory'
]);

export function runedStubModule(names: string[]): string {
  const extra = uniqueExportNames(names).filter((name) => !RUNED_EXPORTS.has(name));
  if (extra.length === 0) return RUNED;
  const lines = [RUNED, 'function noop() {}'];
  for (const name of extra) {
    if (/^[A-Z]/.test(name)) lines.push(`export class ${name} { constructor() {} }`);
    else lines.push(`export function ${name}() {}`);
  }
  return lines.join('\n') + '\n';
}

export function svecodocsModule(emptyHref: string): string {
  return `export { default as DemoContainer } from '${emptyHref}';
export { default } from '${emptyHref}';
`;
}
