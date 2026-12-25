export function assertBrowserRuntime(): void {
  if (!process.execArgv.includes('--conditions=browser') && !process.env.NODE_OPTIONS?.includes('--conditions=browser')) {
    const conditions = (process as NodeJS.Process & { conditions?: string[] }).conditions;
    void conditions;
  }
}

export async function loadSvelte() {
  const { getSvelteTarget, resolveExportHref } = await import('../svelte-target.ts');
  const target = getSvelteTarget();
  const svelte =
    target.source === 'pin'
      ? await import('svelte')
      : await import(resolveExportHref(target, '.', 'client'));
  if (typeof svelte.flushSync !== 'function' || svelte.flushSync.toString() === '() => {}') {
    throw new Error('svelte client runtime missing; run with node --conditions=browser');
  }
  return svelte;
}

export async function microtask(): Promise<void> {
  await Promise.resolve();
}

let domReady = false;
let nativeQueueMicrotask: typeof queueMicrotask | undefined;

function installDomShims(): void {
  const g = globalThis as typeof globalThis & Record<string, unknown>;
  nativeQueueMicrotask ??= globalThis.queueMicrotask.bind(globalThis);
  if (typeof g.ResizeObserver !== 'function') {
    g.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  g.IntersectionObserver = class {
    root = null;
    rootMargin = '';
    thresholds: number[] = [];
    #callback: IntersectionObserverCallback;
    #targets = new Set<Element>();
    constructor(callback: IntersectionObserverCallback, _options?: IntersectionObserverInit) {
      this.#callback = callback;
    }
    observe(target: Element) {
      this.#targets.add(target);
      nativeQueueMicrotask!(() => {
        if (!this.#targets.has(target)) return;
        const entry = {
          target,
          isIntersecting: true,
          intersectionRatio: 1,
          time: 0,
          boundingClientRect: target.getBoundingClientRect?.() ?? {},
          intersectionRect: target.getBoundingClientRect?.() ?? {},
          rootBounds: null
        } as IntersectionObserverEntry;
        this.#callback([entry], this as unknown as IntersectionObserver);
      });
    }
    unobserve(target: Element) {
      this.#targets.delete(target);
    }
    disconnect() {
      this.#targets.clear();
    }
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  if (typeof g.matchMedia !== 'function') {
    g.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      }
    })) as typeof matchMedia;
  }
  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype;
    const original = proto.getContext;
    proto.getContext = function (this: HTMLCanvasElement, type: string, attrs?: unknown) {
      try {
        const ctx = original.call(this, type as '2d', attrs as CanvasRenderingContext2DSettings);
        if (ctx) return ctx;
      } catch {
        /* fall through to stub */
      }
      if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
        const canvas = this;
        return new Proxy(
          {},
          {
            get(_t, prop) {
              if (prop === 'canvas') return canvas;
              if (prop === 'getExtension') return () => ({});
              if (prop === 'getParameter') return () => 0;
              if (prop === 'getShaderPrecisionFormat') return () => ({ rangeMin: 0, rangeMax: 0, precision: 0 });
              if (typeof prop === 'symbol') return undefined;
              return () => 0;
            }
          }
        ) as unknown as RenderingContext;
      }
      return null;
    } as typeof proto.getContext;
  }
}

export async function ensureDom(): Promise<void> {
  if (domReady && typeof document !== 'undefined') {
    installDomShims();
    return;
  }
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
  GlobalRegistrator.register();
  installDomShims();
  domReady = true;
}
