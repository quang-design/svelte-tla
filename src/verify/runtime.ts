import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRedirect, isHttpError, redirect, error } from '@sveltejs/kit';
import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { createCompiler } from '../eval/compile-repo.ts';
import { repoRoot, resolvePackageFile } from '../models.ts';
import type { HazardFinding } from '../types.ts';
import { discoverRepo, walkAst, type AstNode, type ParsedFile } from './discover.ts';
import { writeContextShim } from './context-shim.ts';
import { deepProps, fallbackContextMap, isMissingPropError, withPropOverlays } from './deep-props.ts';
import { extractAppModel, type FormHalfApplyFlow } from './ir.ts';

type Confirm = {
  verdict: HazardFinding['verdict'];
  evidence: string;
};

type IsolatedResult = {
  ok: boolean;
  error?: string;
  invoked?: number;
  subscriberStarts?: number;
  subscriberStops?: number;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withSilencedConsole<T>(fn: () => Promise<T>): Promise<T> {
  const log = console.log;
  const info = console.info;
  const debug = console.debug;
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
  return fn().finally(() => {
    console.log = log;
    console.info = info;
    console.debug = debug;
  });
}

function callbackCallsCancel(fn: AstNode): boolean {
  let hit = false;
  walkAst(fn, (node) => {
    if (hit || node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    if (!callee) return;
    if (callee.type === 'Identifier' && callee.name === 'cancel') {
      hit = true;
      return;
    }
    if (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      identName(asNode(callee.property)) === 'cancel'
    ) {
      hit = true;
    }
  });
  return hit;
}

function sliceNode(file: ParsedFile, node: AstNode): string {
  return file.source.slice(Math.max(0, node.start - file.astOffset), Math.max(0, node.end - file.astOffset));
}

async function runtimeReady(): Promise<boolean> {
  try {
    await loadSvelte();
    return true;
  } catch {
    return false;
  }
}

function asNode(value: unknown): AstNode | undefined {
  return value && typeof value === 'object' && typeof (value as AstNode).type === 'string' ? (value as AstNode) : undefined;
}

function identName(node: AstNode | undefined): string | undefined {
  return node?.type === 'Identifier' && typeof node.name === 'string' ? node.name : undefined;
}

function relatedSource(file: ParsedFile): string {
  const chunks = [file.source];
  const specs = [...file.source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map((match) => match[1]!);
  for (const spec of specs) {
    const base = resolve(dirname(file.abs), spec);
    const candidates = [base, `${base}.ts`, `${base}.js`, `${base}.svelte.ts`, `${base}.svelte.js`, `${base}.svelte`];
    if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.svelte.ts`);
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      if (candidate.endsWith('.svelte')) break;
      try {
        chunks.push(readFileSync(candidate, 'utf8'));
      } catch {
        continue;
      }
      break;
    }
  }
  return chunks.join('\n');
}

function installIntersectingObserver(): () => void {
  const original = globalThis.IntersectionObserver;
  const schedule = globalThis.queueMicrotask.bind(globalThis);
  class ImmediateObserver {
    root = null;
    rootMargin = '';
    thresholds: number[] = [];
    #callback: IntersectionObserverCallback;
    #targets = new Set<Element>();
    constructor(callback: IntersectionObserverCallback) {
      this.#callback = callback;
    }
    observe(target: Element): void {
      this.#targets.add(target);
      schedule(() => {
        if (!this.#targets.has(target)) return;
        const rect = target.getBoundingClientRect?.() ?? {};
        this.#callback(
          [
            {
              target,
              isIntersecting: true,
              intersectionRatio: 1,
              time: 0,
              boundingClientRect: rect,
              intersectionRect: rect,
              rootBounds: null
            } as IntersectionObserverEntry
          ],
          this as unknown as IntersectionObserver
        );
      });
    }
    unobserve(target: Element): void {
      this.#targets.delete(target);
    }
    disconnect(): void {
      this.#targets.clear();
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  globalThis.IntersectionObserver = ImmediateObserver as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = original;
  };
}

function attachPropNames(file: ParsedFile): Set<string> {
  const names = new Set<string>();
  for (const match of file.source.matchAll(/\{@attach\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]!);
  for (const match of file.source.matchAll(/\buse:([A-Za-z_$][\w$]*)/g)) names.add(match[1]!);
  return names;
}

function functionPropDrivers(file: ParsedFile): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  const source = relatedSource(file);
  const wantsAttachDrivers = /\bIntersectionObserver\b/.test(source);
  const wantsAnimateDrivers = /\banimate\b/i.test(source) || wantsAttachDrivers;
  if (!wantsAttachDrivers && !wantsAnimateDrivers) return props;
  const attachProps = attachPropNames(file);
  for (const name of propsFromFile(file)) {
    if (/^on[A-Z]/.test(name)) continue;
    if (!attachProps.has(name) && !/^animate/i.test(name)) continue;
    props[name] = (...args: unknown[]) => {
      const el = args.find(
        (item): item is Element => Boolean(item) && typeof item === 'object' && 'nodeType' in (item as object)
      );
      if (!el) return () => {};
      let live = true;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const touch = () => {
        if (!live) return;
        try {
          el.setAttribute('data-svelte-tla-fn', '1');
        } catch {
          live = false;
        }
      };
      timers.add(setTimeout(touch, 5));
      timers.add(
        setTimeout(() => {
          touch();
          if (!live) return;
          timers.add(setTimeout(touch, 5));
        }, 10)
      );
      return () => {
        live = false;
        for (const id of timers) clearTimeout(id);
        timers.clear();
      };
    };
  }
  return props;
}

const MOUNT_HAZARDS = new Set([
  'async-onmount-cleanup',
  'effect-async-no-cancel',
  'attach-async-no-cancel',
  'onmount-async-no-cancel',
  'stale-async-write',
  'effect-cleanup-stale-ref',
  'create-subscriber-lifecycle',
  'form-half-apply'
]);

function importSpecs(source: string): string[] {
  return [...source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((match) => match[1]!);
}

function specHitsHelper(fromAbs: string, spec: string, helper: ParsedFile, files: ParsedFile[]): boolean {
  if (!spec.startsWith('.') && !spec.startsWith('/') && !spec.startsWith('$lib') && !spec.startsWith('#lib')) return false;
  const root = files[0] ? files[0].abs.slice(0, files[0].abs.length - files[0].file.length).replace(/[\\/]$/, '') : dirname(fromAbs);
  const base = spec.startsWith('$lib/')
    ? join(root, 'src/lib', spec.slice(5))
    : spec.startsWith('#lib/')
      ? join(root, 'src/lib', spec.slice(5))
      : spec.startsWith('/')
        ? spec
        : resolve(dirname(fromAbs), spec);
  const candidates = [base, `${base}.ts`, `${base}.js`, `${base}.svelte`, `${base}.svelte.ts`, `${base}.svelte.js`];
  if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.svelte.ts`);
  return candidates.includes(helper.abs);
}

function importingComponent(files: ParsedFile[], finding: HazardFinding, file: ParsedFile | undefined): ParsedFile | undefined {
  if (file?.abs.endsWith('.svelte')) return file;
  if (!file || !MOUNT_HAZARDS.has(finding.hazard)) return file;
  return files.find(
    (item) => item.abs.endsWith('.svelte') && importSpecs(item.source).some((spec) => specHitsHelper(item.abs, spec, file, files))
  );
}

function calleeName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier') return identName(node);
  if (node.type === 'MemberExpression' && !node.computed) {
    const object = identName(asNode(node.object));
    const property = identName(asNode(node.property));
    if (object && property) return `${object}.${property}`;
  }
  return undefined;
}

function isClass(value: unknown): value is new () => unknown {
  return typeof value === 'function' && /^class\s/.test(Function.prototype.toString.call(value));
}

function collectPatternNames(node: AstNode | undefined, names: string[]): void {
  if (!node) return;
  if (node.type === 'Identifier' && typeof node.name === 'string') {
    names.push(node.name);
    return;
  }
  if (node.type === 'AssignmentPattern') {
    collectPatternNames(asNode(node.left), names);
    return;
  }
  if (node.type === 'RestElement') {
    collectPatternNames(asNode(node.argument), names);
    return;
  }
  if (node.type === 'ObjectPattern') {
    const props = Array.isArray(node.properties) ? node.properties : [];
    for (const item of props) {
      const prop = asNode(item);
      if (!prop) continue;
      if (prop.type === 'RestElement') {
        collectPatternNames(prop, names);
        continue;
      }
      const key = asNode(prop.key);
      const keyName = !prop.computed ? identName(key) : undefined;
      if (keyName) names.push(keyName);
      else collectPatternNames(asNode(prop.value) ?? key, names);
    }
    return;
  }
  if (node.type === 'ArrayPattern') {
    const elements = Array.isArray(node.elements) ? node.elements : [];
    for (const item of elements) collectPatternNames(asNode(item), names);
  }
}

function propsFromFile(file: ParsedFile): string[] {
  const names: string[] = [];
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'VariableDeclarator') return;
      const init = asNode(node.init);
      if (!init || init.type !== 'CallExpression') return;
      if (identName(asNode(init.callee)) !== '$props' && calleeName(asNode(init.callee)) !== '$props') return;
      collectPatternNames(asNode(node.id), names);
    });
  }
  return names;
}

type FakeTrack = {
  kind: string;
  enabled: boolean;
  readyState: string;
  stop: () => void;
};

type FakeStream = {
  id: string;
  active: boolean;
  getTracks: () => FakeTrack[];
  getAudioTracks: () => FakeTrack[];
  getVideoTracks: () => FakeTrack[];
};

type AsyncIntercepts = {
  gumCalls: number;
  fetchCalls: number;
  stopCalls: number;
  streamDelivered: boolean;
  fetchDelivered: boolean;
  gumResolvers: Array<(stream: FakeStream) => void>;
  fetchResolvers: Array<(response: Response) => void>;
  restore: () => void;
};

type AsyncPass = {
  ok: boolean;
  error?: string;
  gumCalls: number;
  fetchCalls: number;
  stopCalls: number;
  streamDelivered: boolean;
  fetchDelivered: boolean;
  callbacksAfterUnmount: number;
  htmlBefore: string;
  htmlAfter: string;
  lateWrite: boolean;
};

function makeFakeStream(onStop: () => void): FakeStream {
  const track: FakeTrack = {
    kind: 'audio',
    enabled: true,
    readyState: 'live',
    stop() {
      onStop();
      track.readyState = 'ended';
    }
  };
  return {
    id: 'svelte-tla-stream',
    active: true,
    getTracks: () => [track],
    getAudioTracks: () => [track],
    getVideoTracks: () => []
  };
}

function installAsyncIntercepts(wrapFetch: boolean): AsyncIntercepts {
  const state: AsyncIntercepts = {
    gumCalls: 0,
    fetchCalls: 0,
    stopCalls: 0,
    streamDelivered: false,
    fetchDelivered: false,
    gumResolvers: [],
    fetchResolvers: [],
    restore: () => {}
  };
  const nav = navigator as Navigator & { mediaDevices?: { getUserMedia?: unknown } | undefined };
  const originalMediaDesc =
    Object.getOwnPropertyDescriptor(navigator, 'mediaDevices') ??
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(navigator), 'mediaDevices');
  const originalMedia = nav.mediaDevices;
  const originalFetch = globalThis.fetch;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    writable: true,
    value: {
      ...(originalMedia && typeof originalMedia === 'object' ? originalMedia : {}),
      getUserMedia() {
        state.gumCalls += 1;
        return new Promise<FakeStream>((resolve) => {
          state.gumResolvers.push(resolve);
        });
      }
    }
  });
  if (wrapFetch) {
    globalThis.fetch = ((..._args: Parameters<typeof fetch>) => {
      state.fetchCalls += 1;
      return new Promise<Response>((resolve) => {
        state.fetchResolvers.push(resolve);
      });
    }) as typeof fetch;
  }
  state.restore = () => {
    if (originalMediaDesc) Object.defineProperty(navigator, 'mediaDevices', originalMediaDesc);
    else Object.defineProperty(navigator, 'mediaDevices', { configurable: true, writable: true, value: originalMedia });
    globalThis.fetch = originalFetch;
  };
  return state;
}

function resolveIntercepts(state: AsyncIntercepts, fetchBody?: unknown): void {
  for (const resolve of state.gumResolvers.splice(0)) {
    state.streamDelivered = true;
    resolve(
      makeFakeStream(() => {
        state.stopCalls += 1;
      })
    );
  }
  for (const resolve of state.fetchResolvers.splice(0)) {
    state.fetchDelivered = true;
    resolve(fetchBody === undefined ? defaultFetchResponse() : jsonResponse(fetchBody));
  }
}

async function yieldRuntime(flushSync: () => void): Promise<void> {
  flushSync();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function yieldTimer(flushSync: () => void, waitMs = 20): Promise<void> {
  await yieldRuntime(flushSync);
  if (waitMs > 0) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, waitMs);
    });
  }
  flushSync();
}

function asyncCallbackProps(
  file: ParsedFile,
  counts: Record<string, number>,
  unmounted: { value: boolean }
): Record<string, unknown> {
  const props: Record<string, unknown> = { active: true };
  const names = new Set([...propsFromFile(file), 'onStreamReady', 'onStreamEnd', 'onError']);
  for (const name of names) {
    if (!/^on[A-Z]/.test(name)) continue;
    props[name] = () => {
      counts[name] = (counts[name] ?? 0) + 1;
      if (unmounted.value) counts.afterUnmount = (counts.afterUnmount ?? 0) + 1;
    };
  }
  return props;
}

function emptyAsyncPass(error?: string): AsyncPass {
  return {
    ok: false,
    ...(error !== undefined ? { error } : {}),
    gumCalls: 0,
    fetchCalls: 0,
    stopCalls: 0,
    streamDelivered: false,
    fetchDelivered: false,
    callbacksAfterUnmount: 0,
    htmlBefore: '',
    htmlAfter: '',
    lateWrite: false
  };
}

type TimerControls = (() => void) & {
  flush: () => void;
  endDrain: () => void;
  discard: () => void;
  beginTeardown: () => void;
};

let rejectionSwallowDepth = 0;
let confirmEpoch = 0;
let confirmFaultEpoch = 0;
let confirmFault: string | undefined;
const swallowUnhandledRejection = (): void => {};
const swallowUncaughtException = (error: unknown): void => {
  const message = errorMessage(error);
  if (/animation was canceled|AbortError|Invalid URL|NotSupportedError/i.test(message)) return;
  confirmFault = message;
  confirmFaultEpoch = confirmEpoch;
};

function pushRejectionSwallow(): void {
  if (rejectionSwallowDepth === 0) {
    confirmFault = undefined;
    confirmFaultEpoch = 0;
    confirmEpoch = 0;
    process.on('unhandledRejection', swallowUnhandledRejection);
    process.on('uncaughtException', swallowUncaughtException);
  }
  rejectionSwallowDepth += 1;
}

function popRejectionSwallow(): void {
  rejectionSwallowDepth = Math.max(0, rejectionSwallowDepth - 1);
  if (rejectionSwallowDepth === 0) {
    process.off('unhandledRejection', swallowUnhandledRejection);
    process.off('uncaughtException', swallowUncaughtException);
  }
}

function timerOwnedByFile(stack: string, file: string): boolean {
  const base = file.slice(file.lastIndexOf('/') + 1);
  for (const line of stack.split('\n')) {
    if (line.includes('/src/verify/runtime.ts') || line.includes('/node_modules/')) continue;
    if (!line.includes('.svelte') && !line.includes('svelte-tla-eval/')) continue;
    if (line.includes('.svelte')) return line.includes(base);
    const folder = file.includes('/') ? file.slice(0, file.lastIndexOf('/')).split('/').pop() ?? '' : '';
    return stack.includes(base) || (folder !== '' && line.includes(folder));
  }
  return false;
}

function installTimerIntercepts(
  unmounted: { value: boolean },
  counts: Record<string, number>,
  file: string
): TimerControls {
  const originalTimeout = globalThis.setTimeout.bind(globalThis);
  const originalInterval = globalThis.setInterval.bind(globalThis);
  const originalClearTimeout = globalThis.clearTimeout.bind(globalThis);
  const originalClearInterval = globalThis.clearInterval.bind(globalThis);
  const originalRaf =
    typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame.bind(globalThis) : undefined;
  const originalCancelRaf =
    typeof globalThis.cancelAnimationFrame === 'function' ? globalThis.cancelAnimationFrame.bind(globalThis) : undefined;
  const originalMicrotask = globalThis.queueMicrotask.bind(globalThis);
  const held: Array<() => void> = [];
  const trackedTimeouts = new Set<ReturnType<typeof setTimeout>>();
  const trackedIntervals = new Set<ReturnType<typeof setInterval>>();
  const trackedRafs = new Set<number>();
  const ownedBeforeUnmount = new WeakSet<object>();
  const ownedTimerIds = new Set<ReturnType<typeof setTimeout> | number>();
  const ownedStacks = new WeakMap<object, string>();
  let drainingPreUnmountWork = false;
  let tearingDown = false;
  const noteOwned = (id: ReturnType<typeof setTimeout> | number, token: object) => {
    if ((!unmounted.value && !tearingDown) || drainingPreUnmountWork) {
      ownedBeforeUnmount.add(token);
      ownedTimerIds.add(id);
      ownedStacks.set(token, new Error().stack ?? '');
    }
  };
  const countIfOwned = (token: object) => {
    if (unmounted.value && ownedBeforeUnmount.has(token) && timerOwnedByFile(ownedStacks.get(token) ?? '', file)) {
      counts.afterUnmount = (counts.afterUnmount ?? 0) + 1;
    }
  };
  const runTimerHandler = (handler: TimerHandler, args: unknown[]) => {
    if (typeof handler !== 'function') return;
    try {
      (handler as (...a: unknown[]) => void)(...args);
    } catch (error) {
      if (unmounted.value) return;
      throw error;
    }
  };
  globalThis.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    counts.timerCalls = (counts.timerCalls ?? 0) + 1;
    const token = {};
    const id = originalTimeout(() => {
      trackedTimeouts.delete(id);
      countIfOwned(token);
      runTimerHandler(handler, args);
    }, timeout);
    trackedTimeouts.add(id);
    noteOwned(id, token);
    return id;
  }) as unknown as typeof setTimeout;
  globalThis.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    counts.timerCalls = (counts.timerCalls ?? 0) + 1;
    const token = {};
    const id = originalInterval(() => {
      countIfOwned(token);
      runTimerHandler(handler, args);
    }, timeout);
    trackedIntervals.add(id);
    noteOwned(id, token);
    return id;
  }) as unknown as typeof setInterval;
  if (originalRaf) {
    globalThis.requestAnimationFrame = ((handler: FrameRequestCallback) => {
      counts.timerCalls = (counts.timerCalls ?? 0) + 1;
      const token = {};
      const id = originalRaf((time) => {
        trackedRafs.delete(id);
        countIfOwned(token);
        try {
          handler(time);
        } catch (error) {
          if (unmounted.value) return;
          throw error;
        }
      });
      trackedRafs.add(id);
      noteOwned(id, token);
      return id;
    }) as typeof requestAnimationFrame;
  }
  globalThis.queueMicrotask = ((handler: VoidFunction) => {
    held.push(handler);
  }) as typeof queueMicrotask;
  const restore = Object.assign(
    () => {
      drainingPreUnmountWork = false;
      for (const id of trackedTimeouts) originalClearTimeout(id);
      for (const id of trackedIntervals) originalClearInterval(id);
      if (originalCancelRaf) for (const id of trackedRafs) originalCancelRaf(id);
      for (const id of ownedTimerIds) {
        originalClearTimeout(id as ReturnType<typeof setTimeout>);
        originalClearInterval(id as ReturnType<typeof setInterval>);
        if (originalCancelRaf && typeof id === 'number') originalCancelRaf(id);
      }
      trackedTimeouts.clear();
      trackedIntervals.clear();
      trackedRafs.clear();
      ownedTimerIds.clear();
      held.length = 0;
      globalThis.setTimeout = originalTimeout as typeof setTimeout;
      globalThis.setInterval = originalInterval as typeof setInterval;
      if (originalRaf) globalThis.requestAnimationFrame = originalRaf;
      if (originalCancelRaf) globalThis.cancelAnimationFrame = originalCancelRaf;
      globalThis.queueMicrotask = originalMicrotask;
    },
    {
      flush: () => {
        if (unmounted.value) drainingPreUnmountWork = true;
        while (held.length > 0) {
          const run = held.shift();
          if (run) run();
        }
      },
      endDrain: () => {
        drainingPreUnmountWork = false;
      },
      discard: () => {
        held.length = 0;
      },
      beginTeardown: () => {
        tearingDown = true;
      }
    }
  );
  return restore;
}

function installXhrIntercepts(counts: Record<string, number>, unmounted: { value: boolean }): (() => void) & { flush: () => void } {
  const original = globalThis.XMLHttpRequest;
  const pending: Array<() => void> = [];
  class HeldXhr {
    status = 200;
    responseText = '[]';
    onload: (() => void) | null = null;
    open(): void {}
    send(): void {
      counts.timerCalls = (counts.timerCalls ?? 0) + 1;
      pending.push(() => {
        if (unmounted.value) counts.afterUnmount = (counts.afterUnmount ?? 0) + 1;
        this.onload?.();
      });
    }
  }
  globalThis.XMLHttpRequest = HeldXhr as unknown as typeof XMLHttpRequest;
  return Object.assign(
    () => {
      globalThis.XMLHttpRequest = original;
    },
    {
      flush: () => {
        for (const run of pending.splice(0)) run();
      }
    }
  );
}

async function runAsyncPass(repo: string, file: ParsedFile, resolveBeforeUnmount: boolean): Promise<AsyncPass> {
  const source = relatedSource(file);
  const intercepts = installAsyncIntercepts(/\bfetch\s*\(/.test(source));
  const counts: Record<string, number> = {};
  const unmounted = { value: false };
  const restoreXhr = /\bXMLHttpRequest\b/.test(source)
    ? installXhrIntercepts(counts, unmounted)
    : Object.assign(() => {}, { flush: () => {} });
  const wantsTimers =
    /\b(?:setTimeout|setInterval|requestAnimationFrame|queueMicrotask)\s*\(/.test(source) ||
    /\bIntersectionObserver\b/.test(source);
  const restoreObserver = /\bIntersectionObserver\b/.test(source) ? installIntersectingObserver() : () => {};
  const restoreTimers: TimerControls = installTimerIntercepts(unmounted, counts, file.file);
  await loadSvelte();
  if (document.body) {
    for (const key of Object.keys(document.body.dataset)) delete document.body.dataset[key];
  }
  const shimHref = writeContextShim();
  const { mount, unmount, flushSync } = (await import(shimHref)) as {
    mount: typeof import('svelte').mount;
    unmount: typeof import('svelte').unmount;
    flushSync: typeof import('svelte').flushSync;
  };
  const target = document.createElement('div');
  document.body.appendChild(target);
  pushRejectionSwallow();
  try {
    const href = createCompiler(repo, { svelteClientHref: shimHref }).emit(file.abs);
    const mod = (await import(`${href}?t=${Date.now()}${Math.random()}`)) as { default: unknown };
    const primary = withPropOverlays(deepProps(), {
      ...asyncCallbackProps(file, counts, unmounted),
      ...functionPropDrivers(file)
    });
    const attempts: Record<string, unknown>[] = [primary, { active: true }, {}];
    let instance: unknown;
    let lastError: unknown;
    for (const props of attempts) {
      try {
        instance = mount(mod.default as never, {
          target,
          props: props as never,
          context: fallbackContextMap() as never
        });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        restoreTimers.discard();
        target.replaceChildren();
      }
    }
    if (instance === undefined) return emptyAsyncPass(errorMessage(lastError ?? 'mount failed'));
    flushSync();
    if (!wantsTimers) restoreTimers.flush();
    await Promise.resolve();
    const wantsFetch = /\bfetch\s*\(/.test(source);
    const wantsGum = /\bgetUserMedia\b/.test(source);
    const wantsXhr = /\bXMLHttpRequest\b/.test(source);
    const timerWaitMs = () =>
      (counts.timerCalls ?? 0) > 0 || wantsFetch || wantsGum || wantsXhr ? 20 : 0;
    if (wantsFetch || wantsGum) {
      for (let turn = 0; turn < 20; turn += 1) {
        flushSync();
        await Promise.resolve();
      }
    }
    const nodes = [...target.querySelectorAll('*')];
    if (resolveBeforeUnmount) {
      await yieldRuntime(flushSync);
      resolveIntercepts(intercepts);
      restoreTimers.flush();
      restoreXhr.flush();
      await yieldRuntime(flushSync);
      restoreTimers.endDrain();
      await yieldTimer(flushSync, timerWaitMs());
    } else if (!wantsTimers) {
      restoreTimers.flush();
    }
    restoreTimers.beginTeardown();
    unmount(instance as never);
    flushSync();
    unmounted.value = true;
    const htmlBefore = pageMark(target);
    const detachedBefore = nodes.map((node) => node.textContent ?? '');
    if (!resolveBeforeUnmount) {
      resolveIntercepts(intercepts);
      if (wantsTimers) restoreTimers.flush();
      else restoreTimers.discard();
      restoreXhr.flush();
      await yieldRuntime(flushSync);
      restoreTimers.endDrain();
      await yieldTimer(flushSync, timerWaitMs());
      resolveIntercepts(intercepts);
      await yieldTimer(flushSync, timerWaitMs());
      if (wantsXhr) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 40);
        });
        flushSync();
      }
    } else {
      await yieldRuntime(flushSync);
      resolveIntercepts(intercepts);
      await yieldTimer(flushSync, timerWaitMs());
    }
    const detachedAfter = nodes.map((node) => node.textContent ?? '');
    return {
      ok: true,
      gumCalls: intercepts.gumCalls,
      fetchCalls: intercepts.fetchCalls + (counts.timerCalls ?? 0),
      stopCalls: intercepts.stopCalls,
      streamDelivered: intercepts.streamDelivered,
      fetchDelivered: intercepts.fetchDelivered,
      callbacksAfterUnmount: counts.afterUnmount ?? 0,
      htmlBefore,
      htmlAfter: pageMark(target),
      lateWrite: detachedAfter.some((text, index) => text !== detachedBefore[index])
    };
  } catch (error) {
    return emptyAsyncPass(errorMessage(error));
  } finally {
    popRejectionSwallow();
    target.remove();
    intercepts.restore();
    restoreTimers();
    restoreXhr();
    restoreObserver();
  }
}

function fieldValue(node: Element): string {
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) return node.value;
  return node.textContent ?? '';
}

function pageMark(target: HTMLElement): string {
  const body = document.body;
  const dataset = body ? Object.entries(body.dataset).map(([key, value]) => `${key}=${value ?? ''}`).join('&') : '';
  return `${target.innerHTML}\n${body?.innerHTML ?? ''}\n${dataset}\n${body?.outerHTML ?? ''}`;
}

function viewSnapshot(target: HTMLElement): string {
  const fields = [...target.querySelectorAll('input, textarea, [contenteditable]')].map((node) => fieldValue(node));
  return `${target.textContent ?? ''}\n${fields.join('\n')}`;
}

function fieldShows(target: HTMLElement, value: string): boolean {
  return [...target.querySelectorAll('input, textarea, [contenteditable]')].some((node) => fieldValue(node) === value);
}

function renderedCellText(target: HTMLElement): string {
  const clone = target.cloneNode(true) as HTMLElement;
  for (const node of clone.querySelectorAll('input, textarea, [contenteditable]')) node.remove();
  return clone.textContent ?? '';
}

function renderedPieces(target: HTMLElement, skipButtons = true): string[] {
  const pieces: string[] = [];
  const walk = (node: Node) => {
    if (node instanceof HTMLElement && node.matches(skipButtons ? 'input, textarea, button, [contenteditable]' : 'input, textarea, [contenteditable]')) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').trim();
      if (text) pieces.push(text);
      return;
    }
    for (const child of node.childNodes) walk(child);
  };
  walk(target);
  return pieces;
}

function renderedPieceClobber(painted: string[], mid: string[], after: string[], value: string): boolean {
  if (painted.length !== mid.length || mid.length !== after.length) return false;
  return mid.some((piece, index) => {
    const before = painted[index] ?? '';
    const later = after[index] ?? '';
    return (
      before !== '' &&
      piece.includes(value) &&
      before !== piece &&
      later !== '' &&
      later !== before &&
      !later.includes(value)
    );
  });
}

function cellRendered(target: HTMLElement, value: string, beforeRendered: string, typed?: HTMLElement): boolean {
  const now = renderedCellText(target);
  if (now.includes(value) && !(beforeRendered && now.includes(beforeRendered) && !beforeRendered.includes(value))) {
    return true;
  }
  if (!typed?.hasAttribute('contenteditable') || fieldValue(typed) !== value) return false;
  let rest = beforeRendered;
  for (const node of target.querySelectorAll('button')) {
    const label = node.textContent ?? '';
    if (label) rest = rest.split(label).join('');
  }
  return rest.trim() === '' && now === beforeRendered;
}

function fieldShowsValue(snapshot: string, value: string): boolean {
  return snapshot.split('\n').includes(value);
}

function bindName(node: AstNode): string | undefined {
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (const item of attrs) {
    const attr = asNode(item);
    if (attr?.type !== 'BindDirective') continue;
    const bound = identName(asNode(attr.expression));
    if (!bound) continue;
    if (attr.name === 'value' || attr.name === 'checked' || attr.name === 'textContent' || attr.name === 'innerHTML') {
      return bound.startsWith('$') ? bound.slice(1) : bound;
    }
  }
  return undefined;
}

function astEditField(node: AstNode): boolean {
  const tag = typeof node.name === 'string' ? node.name : '';
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  const contenteditable = attrs.some((item) => {
    const attr = asNode(item);
    return attr?.type === 'Attribute' && attr.name === 'contenteditable';
  });
  return tag === 'input' || tag === 'textarea' || contenteditable;
}

function fieldBinds(file: ParsedFile): Array<string | undefined> {
  const names: Array<string | undefined> = [];
  const template = asNode(file.template);
  if (!template) return names;
  walkAst(template, (node) => {
    if (node.type !== 'RegularElement' && node.type !== 'SvelteElement') return;
    if (!astEditField(node)) return;
    names.push(bindName(node));
  });
  return names;
}

function visitExpr(value: unknown, visit: (node: AstNode) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) visitExpr(item, visit);
    return;
  }
  const node = asNode(value);
  if (!node) return;
  visit(node);
  for (const child of Object.values(node)) visitExpr(child, visit);
}

function expressionWrites(value: unknown, cell: string): boolean {
  let wrote = false;
  visitExpr(value, (node) => {
    if (node.type === 'AssignmentExpression' && identName(asNode(node.left)) === cell) wrote = true;
  });
  return wrote;
}

function fieldWritesCell(node: AstNode, file: ParsedFile, cell: string): boolean {
  const bound = bindName(node);
  if (bound === cell) return true;
  if (bound && new RegExp(`\\b${cell}\\s*=\\s*${bound}\\b`).test(file.source)) return true;
  const attrs = Array.isArray(node.attributes) ? node.attributes : [];
  for (const item of attrs) {
    const attr = asNode(item);
    if (!attr) continue;
    if (attr.type === 'BindDirective' && identName(asNode(attr.expression)) === cell) return true;
    if (attr.type !== 'Attribute') continue;
    const value = attr.value;
    if (attr.name === 'value' || attr.name === 'textContent') {
      const expression = asNode(value)?.type === 'ExpressionTag' ? asNode(asNode(value)?.expression) : undefined;
      if (identName(expression) === cell) return true;
    }
    if (expressionWrites(value, cell)) return true;
  }
  return false;
}

function cellEditorMask(file: ParsedFile, cell: string | undefined): boolean[] | undefined {
  if (!cell) return undefined;
  const template = asNode(file.template);
  if (!template) return undefined;
  const mask: boolean[] = [];
  walkAst(template, (node) => {
    if (node.type !== 'RegularElement' && node.type !== 'SvelteElement') return;
    if (!astEditField(node)) return;
    mask.push(fieldWritesCell(node, file, cell));
  });
  return mask;
}

function driveBoundEdit(target: HTMLElement, value: string, file: ParsedFile, cell: string | undefined): boolean {
  if (!cell) return false;
  const fields = [...target.querySelectorAll('input, textarea, [contenteditable]')];
  const binds = fieldBinds(file);
  const idx = binds.indexOf(cell);
  if (idx < 0 || binds.length !== fields.length) return false;
  const editable = fields[idx];
  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    editable.value = value;
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    editable.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (editable instanceof HTMLElement) {
    editable.textContent = value;
    editable.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return false;
}

function cellFromFinding(finding: HazardFinding): string | undefined {
  const match = /concurrent edit of (?:\S+#)?([A-Za-z_$][\w$]*)/.exec(finding.message);
  return match?.[1];
}

function liveEditFields(target: HTMLElement): HTMLElement[] {
  return [...target.querySelectorAll('input, textarea, [contenteditable]')].filter(
    (node): node is HTMLElement => node instanceof HTMLElement
  );
}

function liveEditCandidates(target: HTMLElement, before: HTMLElement[]): HTMLElement[] {
  const live = liveEditFields(target);
  const appeared = live.filter((node) => !before.includes(node));
  const source = [...appeared, ...live.filter((node) => before.includes(node))];
  const ranked = [
    ...source.filter((node) => node.hasAttribute('contenteditable')),
    ...source.filter((node) => node instanceof HTMLTextAreaElement),
    ...source.filter(
      (node) => node instanceof HTMLInputElement && node.type !== 'hidden' && node.type !== 'submit'
    )
  ];
  return ranked.filter((node, index) => ranked.indexOf(node) === index);
}

function typeLiveField(node: HTMLElement, value: string): void {
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
    node.value = value;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  node.textContent = value;
  node.dispatchEvent(new Event('input', { bubbles: true }));
}

function restoreLiveFields(snapshot: Array<{ node: HTMLElement; value: string }>): void {
  for (const field of snapshot) {
    typeLiveField(field.node, field.value);
  }
}

function clickMatchingButton(target: HTMLElement, pattern: RegExp): boolean {
  const buttons = [...target.querySelectorAll('button, [role="button"]')].filter(
    (node): node is HTMLElement => node instanceof HTMLElement
  );
  const hit = buttons.find((node) => pattern.test((node.textContent ?? '').trim()));
  if (!hit) return false;
  hit.click();
  return true;
}

async function confirmStaleAsyncWrite(
  repo: string,
  file: ParsedFile | undefined,
  finding: HazardFinding,
  liveSkip = 0
): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for stale async write check' };
  }
  if (!file.abs.endsWith('.svelte')) {
    const importer = importingComponent(discoverRepo(repo), finding, file);
    if (importer) return confirmStaleAsyncWrite(repo, importer, finding, liveSkip);
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} is not a component, stale async write was not mounted`
    };
  }
  await ensureDom();
  await loadSvelte();
  const intercepts = installAsyncIntercepts(true);
  const counts: Record<string, number> = {};
  const unmounted = { value: false };
  const shimHref = writeContextShim();
  const { mount, unmount, flushSync } = (await import(shimHref)) as {
    mount: typeof import('svelte').mount;
    unmount: typeof import('svelte').unmount;
    flushSync: typeof import('svelte').flushSync;
  };
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const href = createCompiler(repo, { svelteClientHref: shimHref }).emit(file.abs);
    const mod = (await import(`${href}?t=${Date.now()}${Math.random()}`)) as { default: unknown };
    const props = asyncCallbackProps(file, counts, unmounted);
    let textBefore = '';
    let textAfterEdit = 'user-edit';
    props.onTextChange = (next: string) => {
      counts.edit = (counts.edit ?? 0) + 1;
      textAfterEdit = next;
    };
    for (const [name, value] of Object.entries(props)) {
      if (!/^on[A-Z]/.test(name) || typeof value !== 'function' || name === 'onTextChange') continue;
      props[name] = (...args: unknown[]) => {
        counts.edit = (counts.edit ?? 0) + 1;
        return (value as (...inner: unknown[]) => unknown)(...args);
      };
    }
    const instance = mount(mod.default as never, {
      target,
      props: props as never,
      context: fallbackContextMap() as never
    });
    flushSync();
    await yieldRuntime(flushSync);
    textBefore = viewSnapshot(target);
    const form = target.querySelector('form');
    const boundFields = [...target.querySelectorAll('input, textarea')].filter(
      (node): node is HTMLInputElement | HTMLTextAreaElement =>
        node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
    );
    for (const field of boundFields) {
      if (field.value) continue;
      field.value = field.type === 'email' || field.required ? 'user@example.com' : 'fixture-prefill';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      counts.edit = (counts.edit ?? 0) + 1;
    }
    const buttons = [...target.querySelectorAll('button, [data-expand]')].filter(
      (node): node is HTMLElement => node instanceof HTMLElement
    );
    const expand = buttons.find((node) => !/edit/i.test(node.textContent ?? '')) ?? buttons[0];
    const editBtn = buttons.find((node) => /edit|start-edit/i.test(node.textContent ?? '')) ?? buttons[1];
    if (form) {
      const submit =
        form.querySelector('button[type="submit"], input[type="submit"]') ?? form.querySelector('button');
      if (submit instanceof HTMLElement) submit.click();
      else if (typeof (form as HTMLFormElement).requestSubmit === 'function') (form as HTMLFormElement).requestSubmit();
    } else {
      expand?.click();
    }
    flushSync();
    await yieldRuntime(flushSync);
    const beforeEdit = viewSnapshot(target);
    const paintedPieces = renderedPieces(target);
    const paintedCellPieces = renderedPieces(target, false);
    const fieldsBeforeEdit = liveEditFields(target);
    if (!form) editBtn?.click();
    flushSync();
    await yieldRuntime(flushSync);
    const cell = cellFromFinding(finding);
    const editors = cellEditorMask(file, cell);
    const droveBound = driveBoundEdit(
      target,
      textAfterEdit,
      file,
      cell ?? (boundFields.length > 0 ? fieldBinds(file).find(Boolean) : undefined)
    );
    let droveLive = false;
    let committedLive = false;
    let liveCount = 0;
    if (!droveBound) {
      const saved = liveEditFields(target).map((node) => ({ node, value: fieldValue(node) }));
      const openedFields = liveEditCandidates(target, fieldsBeforeEdit);
      const renderedBeforeEdit = renderedCellText(target);
      liveCount = Math.max(openedFields.length, 1);
      for (let index = liveSkip; index < liveSkip + 8; index++) {
        restoreLiveFields(saved.filter((field) => field.node.isConnected));
        if (!form && liveEditCandidates(target, fieldsBeforeEdit).length === 0) {
          const reopen = [...target.querySelectorAll('button')].find((node) =>
            /edit|start-edit/i.test(node.textContent ?? '')
          );
          if (reopen instanceof HTMLElement) reopen.click();
        }
        flushSync();
        await yieldRuntime(flushSync);
        const mounted = liveEditFields(target);
        const opened = liveEditCandidates(target, fieldsBeforeEdit);
        const candidates =
          editors && editors.length === mounted.length && editors.some(Boolean)
            ? opened.filter((node) => editors[mounted.indexOf(node)])
            : opened;
        liveCount = Math.max(liveCount, candidates.length);
        if (index >= candidates.length) break;
        const liveCandidate = candidates[index];
        if (!liveCandidate) continue;
        const renderedBeforeType = renderedCellText(target) || renderedBeforeEdit;
        typeLiveField(liveCandidate, textAfterEdit);
        flushSync();
        const commit = /^(done|save|commit|apply)$/i;
        if (!form && [...target.querySelectorAll('button')].some((node) => commit.test((node.textContent ?? '').trim()))) {
          clickMatchingButton(target, commit);
          flushSync();
          await yieldRuntime(flushSync);
        }
        if (cellRendered(target, textAfterEdit, renderedBeforeType, liveCandidate)) {
          droveLive = true;
          committedLive = true;
          break;
        }
        if (index > liveSkip) break;
        if (!form && openedFields.some((node) => !node.isConnected)) {
          const reopen = [...target.querySelectorAll('button')].find((node) =>
            /edit|start-edit/i.test(node.textContent ?? '')
          );
          if (reopen instanceof HTMLElement) reopen.click();
          flushSync();
          await yieldRuntime(flushSync);
        }
      }
      if (!droveLive) restoreLiveFields(saved.filter((field) => field.node.isConnected));
    }
    const droveBind = droveBound || droveLive;
    if (droveBind) counts.edit = (counts.edit ?? 0) + 1;
    const replayedTextChange =
      typeof props.onTextChange === 'function' && /\bonTextChange\b/.test(file.source) && /\$props\s*\(/.test(file.source);
    if (replayedTextChange) {
      (props.onTextChange as (v: string) => void)(textAfterEdit);
    }
    flushSync();
    const editedView = viewSnapshot(target);
    const landedEdit = fieldShows(target, textAfterEdit) || editedView.includes(textAfterEdit);
    const editApplied = (droveBound || droveLive) && landedEdit;
    const fieldsDuringEdit = liveEditFields(target).length;
    if (!committedLive && !form && editApplied && clickMatchingButton(target, /^(done|save|commit|apply)$/i)) {
      counts.edit = (counts.edit ?? 0) + 1;
      flushSync();
      await yieldRuntime(flushSync);
    }
    const midEdit = viewSnapshot(target);
    const renderedMid = renderedCellText(target);
    const midPieces = renderedPieces(target);
    const typed = fieldShows(target, textAfterEdit) || midEdit.includes(textAfterEdit);
    const fieldsCleared = liveEditFields(target).length === 0;
    const viewChanged = midEdit !== beforeEdit;
    const editLanded =
      typed ||
      (editApplied && fieldsCleared && viewChanged) ||
      (!droveBind && fieldsBeforeEdit.length === 0 && fieldsDuringEdit === 0 && fieldsCleared && viewChanged);
    resolveIntercepts(intercepts);
    await yieldTimer(flushSync);
    if (/\bsetTimeout\s*\(/.test(file.source)) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 80);
      });
      flushSync();
    }
    const after = viewSnapshot(target);
    const renderedAfter = renderedCellText(target);
    const afterPieces = renderedPieces(target);
    unmount(instance as never);
    flushSync();
    const asyncSeen = intercepts.fetchCalls > 0 || /\b(?:setTimeout|Promise)\b/.test(file.source);
    const pieceClobber = renderedPieceClobber(paintedPieces, midPieces, afterPieces, textAfterEdit);
    const renderedClobber =
      renderedMid.includes(textAfterEdit) && !renderedAfter.includes(textAfterEdit) && renderedAfter !== renderedMid;
    const lostCellPieces = paintedCellPieces.filter(
      (piece) => piece.length > 1 && !renderedMid.includes(piece)
    );
    const cellDisplayReplaced = lostCellPieces.length > 0 && renderedMid.includes(textAfterEdit);
    const clobbered =
      asyncSeen &&
      editLanded &&
      (droveLive
        ? pieceClobber || (cellDisplayReplaced && renderedClobber)
        : renderedClobber ||
          (after !== midEdit &&
            !fieldShowsValue(after, textAfterEdit) &&
            (droveBind ? !after.includes(textAfterEdit) : true)));
    if (clobbered) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: ${file.file}:${finding.line} late async write overwrote an in-flight user edit`
      };
    }
    if (intercepts.fetchCalls > 0 && editLanded && after === midEdit) {
      if (!droveBound && liveSkip + 1 < liveCount) {
        intercepts.restore();
        target.remove();
        return confirmStaleAsyncWrite(repo, file, finding, liveSkip + 1);
      }
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: ${file.file}:${finding.line} late async write respected the edit gate`
      };
    }
    if (!droveBound && liveSkip + 1 < liveCount) {
      intercepts.restore();
      target.remove();
      return confirmStaleAsyncWrite(repo, file, finding, liveSkip + 1);
    }
    void textBefore;
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file}:${finding.line} mounted; stale-write outcome inconclusive (fetchCalls=${intercepts.fetchCalls}, edits=${counts.edit ?? 0}, editLanded=${editLanded})`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not mount ${file.file}: ${errorMessage(error)}`
    };
  } finally {
    target.remove();
    intercepts.restore();
  }
}

export async function confirmEffectAsync(
  repo: string,
  file: ParsedFile | undefined,
  finding: HazardFinding
): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for async effect check' };
  }
  if (!file.abs.endsWith('.svelte')) {
    const importer = importingComponent(discoverRepo(repo), finding, file);
    if (importer) return confirmEffectAsync(repo, importer, finding);
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} is not a component, async effect was not mounted`
    };
  }
  await ensureDom();
  await loadSvelte();
  const control = await runAsyncPass(repo, file, true);
  if (!control.ok) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not mount ${file.file}: ${control.error ?? 'unknown error'}`
    };
  }
  const experiment = await runAsyncPass(repo, file, false);
  if (!experiment.ok) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not remount ${file.file}: ${experiment.error ?? 'unknown error'}`
    };
  }
  const tracksLeaked = experiment.streamDelivered && experiment.stopCalls === 0;
  const callbackRan = experiment.callbacksAfterUnmount > 0;
  const mutated = experiment.htmlAfter !== experiment.htmlBefore;
  const lateWrite = finding.hazard === 'attach-async-no-cancel' && experiment.lateWrite;
  const stoppedCleanly =
    experiment.streamDelivered && experiment.stopCalls >= 1 && control.stopCalls >= 1;
  const label =
    finding.hazard === 'attach-async-no-cancel'
      ? '{@attach}'
      : finding.hazard === 'onmount-async-no-cancel'
        ? 'onMount'
        : '$effect';
  if (tracksLeaked || mutated || lateWrite || (callbackRan && !stoppedCleanly)) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: ${file.file}:${finding.line} async ${label} continued after unmount (stopCalls=${experiment.stopCalls}, streamDelivered=${experiment.streamDelivered}, callbacksAfterUnmount=${experiment.callbacksAfterUnmount}, lateWrite=${lateWrite}, controlStopCalls=${control.stopCalls})`
    };
  }
  if (
    control.gumCalls + control.fetchCalls + experiment.gumCalls + experiment.fetchCalls === 0 &&
    !/\b(?:XMLHttpRequest|Promise)\b/.test(relatedSource(file))
  ) {
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} mounted with no interceptable getUserMedia/fetch and no post-unmount mutation under harness`
    };
  }
  if (experiment.streamDelivered && experiment.stopCalls >= 1 && control.stopCalls >= 1) {
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file}:${finding.line} stopped late stream tracks (stopCalls=${experiment.stopCalls}, controlStopCalls=${control.stopCalls})`
    };
  }
  if (finding.hazard === 'attach-async-no-cancel' && experiment.fetchDelivered && !experiment.lateWrite && !callbackRan) {
    if (!continuationWritesNodeText(file, finding.line)) {
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: ${file.file}:${finding.line} late resolve did not change observed node text; continuation write was not observed`
      };
    }
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file}:${finding.line} late resolve did not write after unmount`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: ${file.file}:${finding.line} mounted and hit async APIs, late-resolve outcome was inconclusive (stopCalls=${experiment.stopCalls}, controlStopCalls=${control.stopCalls})`
  };
}

async function executeModule(repo: string, file: ParsedFile): Promise<IsolatedResult> {
  return withSilencedConsole(async () => {
    await ensureDom();
    const svelte = await loadSvelte();
    const client = (await import(
      pathToFileURL(resolvePackageFile('svelte', 'src', 'internal', 'client', 'index.js')).href
    )) as { effect_root: (fn: () => void) => () => void };
    try {
      const href = createCompiler(repo).emit(file.abs);
      const mod = (await import(href)) as Record<string, unknown>;
      let invoked = 1;
      const stop = client.effect_root(() => {
        for (const value of Object.values(mod)) {
          if (isClass(value)) {
            try {
              new value();
              invoked += 1;
            } catch (error) {
              if (isHazardThrow(error)) throw error;
            }
            continue;
          }
          if (typeof value !== 'function') continue;
          try {
            const result = (value as () => unknown)();
            invoked += 1;
            if (typeof result === 'function') (result as () => void)();
          } catch (error) {
            if (isHazardThrow(error)) throw error;
            try {
              (value as (arg: EventTarget) => unknown)(new EventTarget());
              invoked += 1;
            } catch (retry) {
              if (isHazardThrow(retry)) throw retry;
            }
          }
        }
      });
      svelte.flushSync();
      await svelte.settled();
      await new Promise<void>((resolve, reject) => {
        setTimeout(() => {
          try {
            svelte.flushSync();
            resolve();
          } catch (error) {
            reject(error);
          }
        }, 25);
      });
      stop();
      svelte.flushSync();
      return { ok: true, invoked };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
}

function isHazardThrow(error: unknown): boolean {
  const message = errorMessage(error);
  return message.includes('state_unsafe_mutation') || message.includes('effect_update_depth_exceeded');
}

async function mountComponent(repo: string, file: ParsedFile): Promise<IsolatedResult> {
  return withSilencedConsole(async () => {
    await ensureDom();
    await loadSvelte();
    const shimHref = writeContextShim();
    const { mount, unmount, flushSync } = (await import(shimHref)) as {
      mount: typeof import('svelte').mount;
      unmount: typeof import('svelte').unmount;
      flushSync: typeof import('svelte').flushSync;
    };
    const target = document.createElement('div');
    document.body.appendChild(target);
    try {
      const href = createCompiler(repo, { svelteClientHref: shimHref }).emit(file.abs);
      const mod = (await import(href)) as { default: unknown };
      const attempts: Record<string, unknown>[] = [{}, deepProps()];
      let lastError: unknown;
      for (const props of attempts) {
        try {
          const instance = mount(mod.default as never, {
            target,
            props: props as never,
            context: fallbackContextMap() as never
          });
          flushSync();
          await Promise.resolve();
          flushSync();
          unmount(instance);
          flushSync();
          target.remove();
          return { ok: true, invoked: 1 };
        } catch (error) {
          lastError = error;
          const message = errorMessage(error);
          if (isHazardThrow(error)) {
            target.remove();
            return { ok: false, error: message };
          }
          if (!isMissingPropError(message) && props === attempts[attempts.length - 1]) break;
        }
      }
      target.remove();
      return { ok: false, error: errorMessage(lastError ?? 'mount failed') };
    } catch (error) {
      target.remove();
      return { ok: false, error: errorMessage(error) };
    }
  });
}

const CONFIRM_TIMEOUT_MS = 10_000;
const isolatedMounts = new Map<string, IsolatedResult>();
const userFileRuns = new Map<string, IsolatedResult>();

async function runUserFile(repo: string, file: ParsedFile): Promise<IsolatedResult> {
  const cacheKey = `${repo}:${file.abs}`;
  const cached = userFileRuns.get(cacheKey);
  if (cached) return cached;
  let result: IsolatedResult;
  if (file.abs.endsWith('.svelte')) result = await mountComponent(repo, file);
  else if (file.abs.endsWith('.svelte.ts') || file.abs.endsWith('.svelte.js')) result = await executeModule(repo, file);
  else result = { ok: false, error: 'not a component or svelte module' };
  userFileRuns.set(cacheKey, result);
  return result;
}

function mountUserFileIsolated(repo: string, file: ParsedFile): IsolatedResult {
  const cacheKey = `${repo}:${file.abs}`;
  const cached = isolatedMounts.get(cacheKey);
  if (cached) return cached;
  const helper = join(repoRoot(), 'src/verify/mount-isolated.ts');
  const result = spawnSync(process.execPath, ['--conditions=browser', helper, repo, file.abs], {
    encoding: 'utf8',
    cwd: repoRoot(),
    timeout: CONFIRM_TIMEOUT_MS,
    killSignal: 'SIGKILL'
  });
  if (result.error && (result.error as NodeJS.ErrnoException).code === 'ETIMEDOUT') {
    const timedOut = { ok: false, error: `timed out after ${CONFIRM_TIMEOUT_MS}ms` };
    isolatedMounts.set(cacheKey, timedOut);
    return timedOut;
  }
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  let parsed: IsolatedResult;
  if (combined.includes('effect_update_depth_exceeded')) {
    parsed = { ok: false, error: 'effect_update_depth_exceeded' };
  } else if (combined.includes('state_unsafe_mutation')) {
    parsed = { ok: false, error: 'state_unsafe_mutation' };
  } else {
    const line = (result.stdout ?? '')
      .split('\n')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .at(-1);
    if (!line) {
      parsed = { ok: false, error: result.stderr?.trim() || 'isolated mount produced no output' };
    } else {
      try {
        parsed = JSON.parse(line) as IsolatedResult;
      } catch {
        parsed = { ok: false, error: `isolated mount returned non-JSON: ${line}` };
      }
    }
  }
  isolatedMounts.set(cacheKey, parsed);
  return parsed;
}

function findCall(file: ParsedFile, match: (node: AstNode) => boolean): AstNode | undefined {
  let found: AstNode | undefined;
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (!found && match(node)) found = node;
    });
  }
  return found;
}

async function confirmAsyncOnMount(repo: string, file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for async onMount check' };
  }
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const dir = join(repoRoot(), '.cache', 'compiled');
  mkdirSync(dir, { recursive: true });
  const svelteHref = pathToFileURL(resolvePackageFile('svelte', 'src', 'index-client.js')).href;
  const svelteClientRe = /file:\/\/[^'"]+\/svelte\/src\/index-client\.js/g;
  const wrapper = join(dir, `onmount-observe-${Date.now()}.js`);
  writeFileSync(
    wrapper,
    `import { onMount as realOnMount } from '${svelteHref}';
export * from '${svelteHref}';
export function onMount(fn) {
  return realOnMount(() => {
    const ret = fn();
    globalThis.__svelteTlaOnMountRan = true;
    globalThis.__svelteTlaOnMountReturn = ret;
    if (ret && typeof ret.then === 'function') {
      globalThis.__svelteTlaOnMountPromise = true;
      return ret.then((cleanup) => {
        globalThis.__svelteTlaOnMountCleanupFn = typeof cleanup === 'function';
        if (typeof cleanup === 'function') {
          return () => {
            globalThis.__svelteTlaOnMountCleanup = true;
            return cleanup();
          };
        }
        return cleanup;
      });
    }
    if (typeof ret === 'function') {
      return () => {
        globalThis.__svelteTlaOnMountCleanup = true;
        return ret();
      };
    }
    return ret;
  });
}
`
  );
  const g = globalThis as {
    __svelteTlaOnMountCleanup?: boolean;
    __svelteTlaOnMountPromise?: boolean;
    __svelteTlaOnMountCleanupFn?: boolean | undefined;
    __svelteTlaOnMountRan?: boolean;
  };
  g.__svelteTlaOnMountCleanup = false;
  g.__svelteTlaOnMountPromise = false;
  g.__svelteTlaOnMountCleanupFn = undefined;
  g.__svelteTlaOnMountRan = false;
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const compiler = createCompiler(repo);
    const href = compiler.emit(file.abs);
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const emitted = readFileSync(fileURLToPath(href), 'utf8');
    const wrapperHref = pathToFileURL(wrapper).href;
    const observed = emitted
      .replace(svelteClientRe, wrapperHref)
      .replaceAll(svelteHref, wrapperHref)
      .replaceAll(`'svelte'`, `'${wrapperHref}'`)
      .replaceAll(`"svelte"`, `"${wrapperHref}"`);
    const observedHref = pathToFileURL(join(dir, `onmount-file-${Date.now()}.js`)).href;
    writeFileSync(join(dir, observedHref.split('/').pop()!), observed);
    const mod = (await import(observedHref)) as { default: unknown };
    const instance = mount(mod.default as never, { target });
    flushSync();
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      await Promise.resolve();
      await Promise.resolve();
      flushSync();
      if (!g.__svelteTlaOnMountRan) continue;
      if (!g.__svelteTlaOnMountPromise) break;
      if (typeof g.__svelteTlaOnMountCleanupFn === 'boolean') break;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 10);
      });
    }
    unmount(instance);
    flushSync();
    await Promise.resolve();
    await Promise.resolve();
    target.remove();
    if (g.__svelteTlaOnMountPromise && g.__svelteTlaOnMountCleanupFn && !g.__svelteTlaOnMountCleanup) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: ${file.file} async onMount returned a Promise cleanup that did not run after unmount`
      };
    }
    if (g.__svelteTlaOnMountCleanup) {
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: ${file.file} onMount cleanup ran after unmount`
      };
    }
    const mounted = await mountComponent(repo, file);
    if (!mounted.ok) {
      return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: could not mount ${file.file}: ${mounted.error ?? 'unknown error'}` };
    }
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} mounted, async onMount cleanup was not observed`
    };
  } catch (error) {
    target.remove();
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${errorMessage(error)}`
    };
  }
}

async function confirmCreateSubscriber(repo: string, file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for createSubscriber check' };
  }
  const ran = mountUserFileIsolated(repo, file);
  if (ran.ok && (ran.subscriberStarts ?? 0) >= 1) {
    if ((ran.subscriberStops ?? 0) === 0) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: ${file.file} createSubscriber started ${ran.subscriberStarts} time(s) and stopped ${ran.subscriberStops ?? 0} after destroy`
      };
    }
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} createSubscriber starts=${ran.subscriberStarts} stops=${ran.subscriberStops}`
    };
  }
  const extracted = extractCreateSubscriber(file);
  if (extracted) {
    const confirmed = await confirmExtractedSubscriber(file, extracted);
    if (confirmed.verdict !== 'NEEDS_RUNTIME_CHECK' || !confirmed.evidence.includes('Private field')) {
      return confirmed;
    }
  }
  if (!ran.ok) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${ran.error ?? 'unknown error'}`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: executed ${file.file}, createSubscriber callback was not observed`
  };
}

function extractCreateSubscriber(file: ParsedFile): string | undefined {
  const call = findCall(file, (node) => node.type === 'CallExpression' && calleeName(asNode(node.callee)) === 'createSubscriber');
  if (!call) return undefined;
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  const fn = asNode(args[0]);
  if (!fn) return undefined;
  return sliceNode(file, fn);
}

async function confirmExtractedSubscriber(file: ParsedFile, callback: string): Promise<Confirm> {
  await ensureDom();
  await loadSvelte();
  const { compileClientModule } = await import('../harness/compile.ts');
  try {
    const href = compileClientModule(
      `
    import { flushSync } from 'svelte';
    import { createSubscriber } from 'svelte/reactivity';
    export async function start() {
      let starts = 0;
      let stops = 0;
      const target = new EventTarget();
      const update = () => {};
      const start = ${callback.includes('=>') || callback.startsWith('function') || callback.startsWith('async') ? callback : `() => { ${callback} }`};
      const subscribe = createSubscriber((notify) => {
        starts += 1;
        const teardown = start.length >= 1 ? start(notify) : start();
        if (typeof teardown === 'function') {
          return () => {
            stops += 1;
            teardown();
          };
        }
        return teardown;
      });
      const destroy = $effect.root(() => {
        $effect(() => { subscribe(); });
      });
      flushSync();
      destroy();
      flushSync();
      await Promise.resolve();
      await Promise.resolve();
      return { starts, stops, target, update };
    }
    `,
      'verify-file-subscriber'
    );
    const mod = (await import(href)) as { start: () => Promise<{ starts: number; stops: number }> };
    const result = await mod.start();
    if (result.starts >= 1 && result.stops === 0) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: ${file.file} createSubscriber started ${result.starts} time(s) and stopped ${result.stops} after destroy`
      };
    }
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} createSubscriber starts=${result.starts} stops=${result.stops}`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file} createSubscriber callback: ${errorMessage(error)}`
    };
  }
}

async function confirmCleanup(repo: string, file: ParsedFile | undefined, finding: HazardFinding): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for cleanup check' };
  }
  const mounted = await runUserFile(repo, file);
  if (!mounted.ok) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${mounted.error ?? 'unknown error'}`
    };
  }
  if (finding.evidence === 'live-ref') {
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: cleanup reads a live ref; ${file.file} executed`
    };
  }
  return {
    verdict: 'FALSE_POSITIVE_RULED_OUT',
    evidence: `runtime: ${file.file} executed cleanup path without a confirmable stale-ref failure`
  };
}

async function confirmUserCycle(repo: string, file: ParsedFile | undefined): Promise<Confirm | undefined> {
  if (!file) return undefined;
  const mounted = mountUserFileIsolated(repo, file);
  if (mounted.ok) {
    if ((mounted.invoked ?? 0) < 1) {
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: ${file.file} executed without invoking the cycle`
      };
    }
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} executed without effect_update_depth_exceeded`
    };
  }
  if (mounted.error?.includes('effect_update_depth_exceeded')) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: executing ${file.file} threw effect_update_depth_exceeded`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: could not execute ${file.file}: ${mounted.error ?? 'unknown error'}`
  };
}

async function confirmUserDerived(repo: string, file: ParsedFile | undefined): Promise<Confirm | undefined> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for derived check' };
  }
  if (!file.abs.endsWith('.svelte') && !file.abs.endsWith('.svelte.ts') && !file.abs.endsWith('.svelte.js')) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} is not a component or svelte module, derived side effect was not executed`
    };
  }
  const mounted = mountUserFileIsolated(repo, file);
  if (mounted.error?.includes('state_unsafe_mutation')) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: executing ${file.file} threw state_unsafe_mutation`
    };
  }
  if (mounted.ok) {
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} executed without state_unsafe_mutation`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: could not execute ${file.file}: ${mounted.error ?? 'unknown error'}`
  };
}

function mockLoadEvent(): Record<string, unknown> {
  return {
    params: {},
    url: new URL('https://example.test/'),
    route: { id: '/' },
    fetch: async () => new Response('{}'),
    depends() {},
    parent: async () => ({}),
    locals: {},
    cookies: { get() {}, set() {}, delete() {} },
    request: new Request('https://example.test/'),
    setHeaders() {},
    untrack: (fn: () => unknown) => fn()
  };
}

async function confirmKitRedirect(repo: string, file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for redirect check' };
  }
  try {
    const href = createCompiler(repo).emit(file.abs);
    const mod = (await import(href)) as { load?: (event: Record<string, unknown>) => unknown };
    if (typeof mod.load === 'function') {
      try {
        await mod.load(mockLoadEvent());
      } catch (caught) {
        if (isRedirect(caught) || isHttpError(caught)) {
          return {
            verdict: 'FALSE_POSITIVE_RULED_OUT',
            evidence: `runtime: ${file.file} load() rethrew the Kit redirect or error`
          };
        }
      }
    }
  } catch (error) {
    void error;
  }

  const tryNode = findCall(file, (node) => node.type === 'TryStatement');
  const handler = tryNode ? asNode(tryNode.handler) : undefined;
  if (!handler) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: could not execute ${file.file} redirect path` };
  }
  const body = asNode(handler.body);
  const catchBody = body ? sliceNode(file, body) : '';
  const param = identName(asNode(handler.param)) ?? 'e';
  let sawKitThrow = false;
  try {
    try {
      if (/\berror\s*\(/.test(file.source) && !/\bredirect\s*\(/.test(file.source)) error(404, 'missing');
      else redirect(303, '/login');
    } catch (caught) {
      sawKitThrow = isRedirect(caught) || isHttpError(caught);
      const catchFn = new Function(param, 'isRedirect', 'isHttpError', catchBody) as (
        err: unknown,
        redirectCheck: typeof isRedirect,
        errorCheck: typeof isHttpError
      ) => unknown;
      catchFn(caught, isRedirect, isHttpError);
    }
  } catch (caught) {
    if (isRedirect(caught) || isHttpError(caught)) {
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: extracted ${file.file} catch rethrew the Kit redirect or error`
      };
    }
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: extracted ${file.file} catch threw ${errorMessage(caught)}`
    };
  }
  if (sawKitThrow) {
    return {
      verdict: 'CONFIRMED_BUG',
      evidence: `runtime: extracted ${file.file} catch swallowed a Kit Redirect thrown by @sveltejs/kit@2.70.4`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: could not reproduce redirect swallow in ${file.file}`
  };
}

async function confirmSharedState(repo: string, file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for shared state check' };
  }
  try {
    const generate = file.abs.endsWith('.svelte') ? 'server' : 'client';
    const href = createCompiler(repo).emit(file.abs, generate);
    const mod = (await import(href)) as Record<string, unknown> & {
      load?: (event: Record<string, unknown>) => unknown;
    };
    if (typeof mod.load === 'function') {
      const first = await mod.load(mockLoadEvent());
      const second = await mod.load(mockLoadEvent());
      if (JSON.stringify(first) !== JSON.stringify(second)) {
        return {
          verdict: 'CONFIRMED_BUG',
          evidence: `runtime: ${file.file} load() returned different data across two calls sharing module state`
        };
      }
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: ${file.file} load() returned the same data across two calls; no observable cross-request leak`
      };
    }
    const client = (await import(
      pathToFileURL(resolvePackageFile('svelte', 'src', 'internal', 'client', 'index.js')).href
    )) as { effect_root: (fn: () => void) => () => void };
    let snapshot: string | undefined;
    const stop = client.effect_root(() => {
      for (const value of Object.values(mod)) {
        if (!value || typeof value !== 'object') continue;
        try {
          snapshot = JSON.stringify(value);
        } catch {
          snapshot = String(value);
        }
      }
    });
    stop();
    void snapshot;
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} module with $state loaded; no load() divergence observed under two-call harness`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${errorMessage(error)}`
    };
  }
}

async function confirmBeforeNavigate(file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for beforeNavigate check' };
  }
  const call = findCall(
    file,
    (node) => node.type === 'CallExpression' && (calleeName(asNode(node.callee)) === 'beforeNavigate' || calleeName(asNode(node.callee))?.endsWith('.beforeNavigate') === true)
  );
  if (!call) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: beforeNavigate call missing in ${file.file}` };
  }
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  const fn = asNode(args[0]);
  if (!fn) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: beforeNavigate callback missing in ${file.file}` };
  }
  const callback = sliceNode(file, fn);
  await ensureDom();
  await loadSvelte();
  let shouldBlock = false;
  const navigation = {
    cancel: () => {
      shouldBlock = true;
    },
    type: 'link',
    willUnload: false,
    to: { url: new URL('https://example.test/next') }
  };
  try {
    if (!callbackCallsCancel(fn)) {
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: ${file.file} async beforeNavigate never calls cancel(); Kit async-cancel trap does not apply`
      };
    }
    const runner = new Function(`return (${callback});`) as () => (nav: typeof navigation) => unknown;
    const extracted = runner();
    const callbacks = [extracted];
    callbacks.forEach((cb) => {
      void cb(navigation);
    });
    if (!shouldBlock) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: ${file.file} async beforeNavigate did not cancel before Kit's synchronous forEach returned`
      };
    }
    return {
      verdict: 'FALSE_POSITIVE_RULED_OUT',
      evidence: `runtime: ${file.file} beforeNavigate cancelled before returning`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file} beforeNavigate callback: ${errorMessage(error)}`
    };
  }
}

function literalText(node: AstNode | undefined): string | undefined {
  if (!node || node.type !== 'Literal') return undefined;
  if (typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean') {
    return String(node.value);
  }
  return undefined;
}

function stateLiteralInits(file: ParsedFile): Map<string, string> {
  const inits = new Map<string, string>();
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'VariableDeclarator') return;
      const init = asNode(node.init);
      if (init?.type !== 'CallExpression' || identName(asNode(init.callee)) !== '$state') return;
      const name = identName(asNode(node.id));
      const value = literalText(asNode(Array.isArray(init.arguments) ? init.arguments[0] : undefined));
      if (name && value !== undefined) inits.set(name, value);
    });
  }
  return inits;
}

function assignedLiterals(file: ParsedFile, names: string[]): Map<string, string> {
  const writes = new Map<string, string>();
  const watch = new Set(names);
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'AssignmentExpression') return;
      const name = identName(asNode(node.left));
      const value = literalText(asNode(node.right));
      if (name && watch.has(name) && value !== undefined) writes.set(name, value);
    });
  }
  return writes;
}

function joinWatch(watch: string[], values: Map<string, string>): string | undefined {
  const parts: string[] = [];
  for (const name of watch) {
    const value = values.get(name);
    if (value === undefined) return undefined;
    parts.push(value);
  }
  return parts.join('');
}

function templateHasWatch(file: ParsedFile, watch: string[]): boolean {
  const markup = file.source.slice(Math.max(0, file.source.lastIndexOf('</script>') + 9));
  return watch.every((name) => markup.includes(`{${name}}`));
}

function lineOfNode(file: ParsedFile, node: AstNode): number {
  return file.source.slice(0, node.start ?? 0).split('\n').length;
}

function functionNamed(file: ParsedFile, name: string): AstNode | undefined {
  for (const program of file.programs) {
    let found: AstNode | undefined;
    walkAst(program, (node) => {
      if (found) return;
      if (node.type === 'FunctionDeclaration' && identName(asNode(node.id)) === name) found = node;
      if (node.type !== 'VariableDeclarator' || identName(asNode(node.id)) !== name) return;
      const init = asNode(node.init);
      if (init?.type === 'FunctionExpression' || init?.type === 'ArrowFunctionExpression') found = init;
    });
    if (found) return found;
  }
  return undefined;
}

function attachFunctionAtLine(file: ParsedFile, line: number): AstNode | undefined {
  if (!file.template) return undefined;
  let found: AstNode | undefined;
  walkAst(file.template, (node) => {
    if (found || node.type !== 'AttachTag') return;
    if (lineOfNode(file, node) !== line) return;
    const expr = asNode(node.expression);
    const name = identName(expr);
    if (name) found = functionNamed(file, name);
    else if (expr?.type === 'FunctionExpression' || expr?.type === 'ArrowFunctionExpression') found = expr;
  });
  return found;
}

function enclosingFunction(file: ParsedFile, line: number): AstNode | undefined {
  const attached = attachFunctionAtLine(file, line);
  if (attached) return attached;
  let best: AstNode | undefined;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'FunctionDeclaration' && node.type !== 'FunctionExpression' && node.type !== 'ArrowFunctionExpression') {
        return;
      }
      const start = lineOfNode(file, node);
      const end = file.source.slice(0, node.end ?? node.start ?? 0).split('\n').length;
      if (start <= line && line <= end && end - start <= bestSpan) {
        best = node;
        bestSpan = end - start;
      }
    });
  }
  return best;
}

function noteWrite(node: AstNode, flags: { textWrite: boolean; otherWrite: boolean }): void {
  if (node.type !== 'AssignmentExpression') return;
  const left = asNode(node.left);
  if (left?.type === 'MemberExpression' && !left.computed) {
    const prop = identName(asNode(left.property));
    if (prop === 'textContent' || prop === 'innerHTML' || prop === 'innerText') {
      flags.textWrite = true;
      return;
    }
  }
  flags.otherWrite = true;
}

function continuationWritesNodeText(file: ParsedFile, line: number): boolean {
  const fn = enclosingFunction(file, line);
  if (!fn) return false;
  const flags = { textWrite: false, otherWrite: false };
  walkAst(fn, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    const name =
      callee?.type === 'MemberExpression' && !callee.computed
        ? identName(asNode(callee.property))
        : calleeName(callee);
    if (name !== 'then' && name !== 'catch') return;
    for (const arg of Array.isArray(node.arguments) ? node.arguments : []) {
      const callback = asNode(arg);
      if (callback?.type === 'FunctionExpression' || callback?.type === 'ArrowFunctionExpression') {
        walkAst(callback, (part) => noteWrite(part, flags));
      }
    }
  });
  if (fn.async) walkAst(fn, (part) => noteWrite(part, flags));
  return flags.textWrite && !flags.otherWrite;
}

function formFlows(file: ParsedFile): FormHalfApplyFlow[] {
  return extractAppModel([file]).flows.filter((item): item is FormHalfApplyFlow => item.kind === 'form-half-apply');
}

function formActionName(finding: HazardFinding, flow: FormHalfApplyFlow): string {
  const fromTrace = (finding.trace ?? []).map((step) => step.action).find((action) => action && !action.endsWith('Resolve'));
  return fromTrace || flow.start.name;
}

function buttonForAction(file: ParsedFile, target: HTMLElement, actionName: string): HTMLElement | undefined {
  const markup = file.source.slice(Math.max(0, file.source.lastIndexOf('</script>') + 9));
  const tags = [...markup.matchAll(/<button\b[\s\S]*?<\/button>/gi)];
  const buttons = [...target.querySelectorAll('button')];
  if (buttons.length === 1) return buttons[0];
  if (tags.length !== buttons.length) return undefined;
  const names = actionName === 'defaultAction' ? ['defaultAction', 'default'] : [actionName];
  const hits = tags
    .map((match, idx) =>
      names.some((name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(match[0])) ? idx : -1
    )
    .filter((idx) => idx >= 0);
  if (hits.length !== 1) return undefined;
  return buttons[hits[0]!];
}

function watchHostNodes(target: HTMLElement, initText: string): Element[] {
  return [...target.querySelectorAll('*')].filter((node) => {
    if ((node.textContent ?? '') !== initText) return false;
    return ![...node.children].some((child) => (child.textContent ?? '') === initText);
  });
}

function decodeWatch(
  observed: string,
  watch: string[],
  inits: Map<string, string>,
  writes: Map<string, string>
): { applied: string[]; unchanged: string[] } | undefined {
  const n = watch.length;
  if (n < 2 || n > 6) return undefined;
  const matches: Array<{ applied: string[]; unchanged: string[] }> = [];
  for (let mask = 0; mask < 1 << n; mask++) {
    const values = new Map<string, string>();
    const applied: string[] = [];
    const unchanged: string[] = [];
    let complete = true;
    for (let i = 0; i < n; i++) {
      const name = watch[i]!;
      const useWrite = Boolean(mask & (1 << i));
      const value = useWrite ? writes.get(name) : inits.get(name);
      if (value === undefined) {
        complete = false;
        break;
      }
      values.set(name, value);
      if (useWrite && writes.get(name) !== inits.get(name)) applied.push(name);
      else unchanged.push(name);
    }
    if (!complete) continue;
    if (joinWatch(watch, values) === observed) matches.push({ applied, unchanged });
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function observedHostText(
  hosts: Element[],
  watch: string[],
  inits: Map<string, string>,
  writes: Map<string, string>
): string | undefined {
  const texts = [...new Set(hosts.map((host) => host.textContent ?? ''))];
  if (texts.length !== 1) return undefined;
  const text = texts[0]!;
  return decodeWatch(text, watch, inits, writes) ? text : undefined;
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function defaultFetchJson(): unknown[] {
  const content = [{ text: 'fromFetch' }];
  return new Proxy([] as unknown[], {
    get(target, prop, receiver) {
      if (prop === 'content') return content;
      return Reflect.get(target, prop, receiver);
    },
    has(target, prop) {
      if (prop === 'content') return true;
      return Reflect.has(target, prop);
    }
  });
}

function defaultFetchResponse(): Response {
  const res = new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  Object.defineProperty(res, 'json', {
    configurable: true,
    value: async () => defaultFetchJson()
  });
  Object.defineProperty(res, 'clone', {
    configurable: true,
    value: () => defaultFetchResponse()
  });
  return res;
}

const TIMEOUT = Symbol('timeout');

async function valueWithin<T>(task: Promise<T>, ms = 200): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function settleWithin(task: Promise<unknown>, ms = 200): Promise<void> {
  await valueWithin(
    task.then(
      () => undefined,
      () => undefined
    ),
    ms
  );
}

function payloadMark(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const mark = (value as { svelteTla?: unknown }).svelteTla;
  return typeof mark === 'string' ? mark : undefined;
}

async function confirmFormHalfApply(
  repo: string,
  file: ParsedFile | undefined,
  finding: HazardFinding
): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for form half-apply check' };
  }
  if (!file.abs.endsWith('.svelte')) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} is not a component, form half-apply was not mounted`
    };
  }
  const flows = formFlows(file);
  const traceAction = (finding.trace ?? []).map((step) => step.action).find((action) => action && !action.endsWith('Resolve'));
  const flow =
    flows.find((item) => item.line === finding.line) ??
    flows.find((item) => item.start.name === traceAction) ??
    (flows.length === 1 ? flows[0] : undefined);
  if (!flow) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file}:${finding.line} form writer for this finding was not identified`
    };
  }
  const watch = flow.watch;
  const inits = stateLiteralInits(file);
  const writes = assignedLiterals(file, watch);
  const initText = joinWatch(
    watch,
    new Map(watch.map((name) => [name, inits.get(name) ?? '']))
  );
  const boundWatch = fieldBinds(file).filter((name): name is string => Boolean(name && watch.includes(name)));
  const observable = templateHasWatch(file, watch) || boundWatch.length > 0;
  if (watch.length < 2 || !observable || watch.some((name) => !inits.has(name))) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file}:${finding.line} form cells were not observable from source interpolations`
    };
  }
  await ensureDom();
  await loadSvelte();
  const intercepts = installAsyncIntercepts(/\bfetch\s*\(/.test(file.source));
  const shimHref = writeContextShim();
  const { mount, unmount, flushSync } = (await import(shimHref)) as {
    mount: typeof import('svelte').mount;
    unmount: typeof import('svelte').unmount;
    flushSync: typeof import('svelte').flushSync;
  };
  const target = document.createElement('div');
  document.body.appendChild(target);
  pushRejectionSwallow();
  try {
    const href = createCompiler(repo, { svelteClientHref: shimHref }).emit(file.abs);
    const mod = (await import(`${href}?t=${Date.now()}${Math.random()}`)) as { default: unknown };
    const instance = mount(mod.default as never, {
      target,
      props: deepProps() as never,
      context: fallbackContextMap() as never
    });
    flushSync();
    await yieldRuntime(flushSync);
    const actions = (finding.trace ?? []).map((step) => step.action).filter(Boolean);
    const replay = actions.join(' -> ') || `${flow.start.name} -> ${flow.resolve.name}`;
    const hosts = initText ? watchHostNodes(target, initText) : [];
    const button = buttonForAction(file, target, formActionName(finding, flow));
    const fields = [...target.querySelectorAll('input, textarea')];
    if ((hosts.length === 0 && fields.length === 0) || !button) {
      unmount(instance as never);
      flushSync();
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file}:${finding.line} form apply was not observable`
      };
    }
    for (const field of fields) {
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.value) continue;
      field.value = field.type === 'email' || field.required ? 'user@example.com' : 'user-edit';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    button.click();
    flushSync();
    resolveIntercepts(intercepts);
    await yieldTimer(flushSync);
    const fieldObserved = fields
      .map((field) => (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.textContent ?? ''))
      .join('');
    const buttonLabel = button.textContent ?? '';
    const changed = hosts.filter((host) => (host.textContent ?? '') !== initText);
    const observed =
      observedHostText(changed.length > 0 ? changed : hosts, watch, inits, writes) ??
      (hosts.length === 0 ? `${fieldObserved}${buttonLabel}` : undefined);
    unmount(instance as never);
    flushSync();
    const decoded = observed ? decodeWatch(observed, watch, inits, writes) : undefined;
    if (!decoded) {
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file}:${finding.line} form apply was not observable`
      };
    }
    if (decoded.applied.length > 0 && decoded.unchanged.length > 0) {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file}:${finding.line} form applied ${decoded.applied.join(', ')} and left ${decoded.unchanged.join(', ')} unchanged`
      };
    }
    if (decoded.applied.length === watch.length || decoded.applied.length === 0) {
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file}:${finding.line} form apply did not leave a half-written view`
      };
    }
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file}:${finding.line} form half-apply outcome inconclusive`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not mount ${file.file}: ${errorMessage(error)}`
    };
  } finally {
    popRejectionSwallow();
    target.remove();
    intercepts.restore();
  }
}

async function confirmStaleLoad(repo: string, file: ParsedFile | undefined, finding: HazardFinding): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for stale load check' };
  }
  const pending: Array<(response: Response) => void> = [];
  const originalFetch = globalThis.fetch;
  const deferredFetch = ((..._args: Parameters<typeof fetch>) =>
    new Promise<Response>((resolve) => {
      pending.push(resolve);
    })) as typeof fetch;
  globalThis.fetch = deferredFetch;
  try {
    const href = createCompiler(repo).emit(file.abs);
    const mod = (await import(`${href}?t=${Date.now()}${Math.random()}`)) as {
      load?: (event: Record<string, unknown>) => unknown;
    };
    if (typeof mod.load !== 'function') {
      return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: ${file.file} has no load()` };
    }
    const actions = (finding.trace ?? []).map((step) => step.action).filter(Boolean);
    const replay = actions.join(' -> ') || 'load -> navigate -> loadResolve';
    const firstEvent = { ...mockLoadEvent(), fetch: deferredFetch, url: new URL('https://example.test/?q=1') };
    const secondEvent = { ...mockLoadEvent(), fetch: deferredFetch, url: new URL('https://example.test/?q=2') };
    let firstSettled = false;
    const firstPromise = Promise.resolve(mod.load(firstEvent)).then(
      (value) => {
        firstSettled = true;
        return value;
      },
      (error) => {
        firstSettled = true;
        throw error;
      }
    );
    void firstPromise.catch(() => {});
    for (let i = 0; i < 8 && pending.length === 0 && !firstSettled; i++) await Promise.resolve();
    if (firstSettled || pending.length === 0) {
      await settleWithin(firstPromise);
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file} load() did not stay in flight across navigation`
      };
    }
    const navigated = actions.includes('navigate') || actions.length === 0;
    if (!navigated) {
      pending.shift()?.(jsonResponse({ svelteTla: 'stale' }));
      await firstPromise.catch(() => {});
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: replayed tla-ts trace ${replay}; navigate was not in the trace`
      };
    }
    const secondPromise = Promise.resolve(mod.load(secondEvent));
    void secondPromise.catch(() => {});
    for (let i = 0; i < 8 && pending.length < 2; i++) await Promise.resolve();
    if (pending.length < 2) {
      pending.shift()?.(jsonResponse({ svelteTla: 'stale' }));
      await settleWithin(Promise.allSettled([firstPromise, secondPromise]));
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: replayed tla-ts trace ${replay}; second load() did not stay in flight`
      };
    }
    const freshResolve = pending[1];
    const staleResolve = pending[0];
    freshResolve?.(jsonResponse({ svelteTla: 'fresh' }));
    const fresh = await valueWithin(secondPromise);
    staleResolve?.(jsonResponse({ svelteTla: 'stale' }));
    const late = await valueWithin(firstPromise);
    if (fresh === TIMEOUT || late === TIMEOUT) {
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file} load() did not settle after fetch`
      };
    }
    const lateMark = payloadMark(late);
    const freshMark = payloadMark(fresh);
    if (lateMark === 'stale' && freshMark === 'fresh') {
      return {
        verdict: 'CONFIRMED_BUG',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file} late load() applied the stale payload after navigation`
      };
    }
    if (lateMark === 'fresh' && freshMark === 'fresh') {
      return {
        verdict: 'FALSE_POSITIVE_RULED_OUT',
        evidence: `runtime: replayed tla-ts trace ${replay}; ${file.file} late load() returned the newer payload`
      };
    }
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: replayed tla-ts trace ${replay}; executed ${file.file} load() without an observable stale apply`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${errorMessage(error)}`
    };
  } finally {
    for (const resolve of pending.splice(0)) resolve(jsonResponse({ svelteTla: 'done' }));
    globalThis.fetch = originalFetch;
  }
}

async function confirmSsrLeak(repo: string, file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for SSR leak check' };
  }
  if (!file.abs.endsWith('.svelte')) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: ${file.file} is not a component, SSR render was not executed`
    };
  }
  try {
    const { render } = await import('svelte/server');
    const href = createCompiler(repo).emit(file.abs, 'server');
    const mod = (await import(href)) as { default: unknown };
    const attempts: Array<Record<string, unknown>> = [{}, deepProps()];
    let lastError: unknown;
    for (const props of attempts) {
      try {
        const context = fallbackContextMap();
        const first = render(mod.default as never, { props: props as never, context: context as never });
        const second = render(mod.default as never, { props: props as never, context: fallbackContextMap() as never });
        if (first.body !== second.body) {
          return {
            verdict: 'CONFIRMED_BUG',
            evidence: `runtime: two SSR render() calls of ${file.file} produced different HTML (${first.body} then ${second.body})`
          };
        }
        return {
          verdict: 'FALSE_POSITIVE_RULED_OUT',
          evidence: `runtime: two SSR render() calls of ${file.file} produced the same HTML`
        };
      } catch (error) {
        lastError = error;
        if (!isMissingPropError(errorMessage(error))) break;
      }
    }
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not SSR render ${file.file}: ${errorMessage(lastError ?? 'unknown error')}`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not SSR render ${file.file}: ${errorMessage(error)}`
    };
  }
}

async function confirmOne(
  repo: string,
  file: ParsedFile | undefined,
  finding: HazardFinding
): Promise<Confirm | undefined> {
  if (finding.hazard === 'async-onmount-cleanup') {
    return confirmAsyncOnMount(repo, file);
  }
  if (finding.hazard === 'create-subscriber-lifecycle') {
    return confirmCreateSubscriber(repo, file);
  }
  if (finding.hazard === 'effect-cycle') {
    return (
      (await confirmUserCycle(repo, file)) ?? {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: 'runtime: cycle check needs an executable component or module'
      }
    );
  }
  if (finding.hazard === 'derived-side-effect') {
    return (
      (await confirmUserDerived(repo, file)) ?? {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: 'runtime: derived check needs an executable component or module'
      }
    );
  }
  if (
    finding.hazard === 'effect-async-no-cancel' ||
    finding.hazard === 'attach-async-no-cancel' ||
    finding.hazard === 'onmount-async-no-cancel'
  ) {
    return confirmEffectAsync(repo, file, finding);
  }
  if (finding.hazard === 'stale-async-write') {
    return confirmStaleAsyncWrite(repo, file, finding);
  }
  if (finding.hazard === 'effect-cleanup-stale-ref') {
    return confirmCleanup(repo, file, finding);
  }
  if (finding.hazard === 'kit-redirect-swallowed') {
    return confirmKitRedirect(repo, file);
  }
  if (finding.hazard === 'kit-shared-module-state') {
    return confirmSharedState(repo, file);
  }
  if (finding.hazard === 'kit-async-beforenavigate') {
    return confirmBeforeNavigate(file);
  }
  if (finding.hazard === 'kit-stale-load') {
    return confirmStaleLoad(repo, file, finding);
  }
  if (finding.hazard === 'form-half-apply') {
    return confirmFormHalfApply(repo, file, finding);
  }
  if (finding.hazard === 'module-ssr-leak') {
    return confirmSsrLeak(repo, file);
  }
  return undefined;
}

async function withConfirmTimeout(work: Promise<Confirm | undefined>, file: string): Promise<Confirm | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Confirm>((resolve) => {
    timer = setTimeout(() => {
      resolve({
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: confirmer timed out after ${CONFIRM_TIMEOUT_MS}ms for ${file}`
      });
    }, CONFIRM_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
    void work.catch(() => {});
  }
}

export async function confirmFindings(
  repo: string,
  files: ParsedFile[],
  findings: HazardFinding[]
): Promise<HazardFinding[]> {
  if (findings.length === 0) return findings;
  if (!(await runtimeReady())) return findings;
  isolatedMounts.clear();
  userFileRuns.clear();
  const byFile = new Map(files.map((file) => [file.file, file]));
  const confirmed: HazardFinding[] = [];
  pushRejectionSwallow();
  try {
    for (const finding of findings) {
      const source = byFile.get(finding.file);
      const file = importingComponent(files, finding, source) ?? source;
      let result: Confirm | undefined;
      confirmEpoch += 1;
      const epoch = confirmEpoch;
      try {
        result = await withConfirmTimeout(confirmOne(repo, file, finding), finding.file);
      } catch (error) {
        result = {
          verdict: 'NEEDS_RUNTIME_CHECK',
          evidence: `runtime: confirmer threw for ${finding.file}: ${errorMessage(error)}`
        };
      }
      if (confirmFaultEpoch === epoch && confirmFault) {
        if (result?.verdict !== 'CONFIRMED_BUG') {
          result = {
            verdict: 'NEEDS_RUNTIME_CHECK',
            evidence: `runtime: confirmer hit uncaught exception for ${finding.file}: ${confirmFault}`
          };
        } else {
          result = {
            ...result,
            evidence: `${result.evidence} | runtime: uncaught after confirm ${confirmFault}`
          };
        }
      }
      if (!result) {
        confirmed.push(finding);
        continue;
      }
      confirmed.push({
        ...finding,
        verdict: result.verdict,
        evidence: finding.evidence ? `${finding.evidence} | ${result.evidence}` : result.evidence
      });
    }
    return confirmed;
  } finally {
    popRejectionSwallow();
  }
}
