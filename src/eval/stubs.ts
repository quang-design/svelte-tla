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

export const APP_STATE = `export const page = { url: new URL('https://example.test/'), data: {}, params: {}, route: { id: '/' }, status: 200, error: null, form: null };
export const navigating = null;
export const updated = { current: false };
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

export const BITS = `function part() { return {}; }
export const Dialog = { Root: part, Portal: part, Content: part, Overlay: part, Trigger: part, Close: part, Title: part, Description: part };
export const Avatar = { Root: part, Image: part, Fallback: part };
export const Separator = { Root: part };
export const Label = { Root: part };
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
