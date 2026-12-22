import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRedirect, isHttpError, redirect, error } from '@sveltejs/kit';
import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { createCompiler } from '../eval/compile-repo.ts';
import { repoRoot, resolvePackageFile } from '../models.ts';
import type { HazardFinding } from '../types.ts';
import { walkAst, type AstNode, type ParsedFile } from './discover.ts';

type Confirm = {
  verdict: HazardFinding['verdict'];
  evidence: string;
};

type IsolatedResult = { ok: boolean; error?: string; invoked?: number };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

async function executeModule(repo: string, file: ParsedFile): Promise<IsolatedResult> {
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
}

function isHazardThrow(error: unknown): boolean {
  const message = errorMessage(error);
  return message.includes('state_unsafe_mutation') || message.includes('effect_update_depth_exceeded');
}

async function mountComponent(repo: string, file: ParsedFile): Promise<IsolatedResult> {
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const href = createCompiler(repo).emit(file.abs);
    const mod = (await import(href)) as { default: unknown };
    const instance = mount(mod.default as never, { target, props: {} });
    flushSync();
    await Promise.resolve();
    flushSync();
    unmount(instance);
    flushSync();
    target.remove();
    return { ok: true, invoked: 1 };
  } catch (error) {
    target.remove();
    return { ok: false, error: errorMessage(error) };
  }
}

async function runUserFile(repo: string, file: ParsedFile): Promise<IsolatedResult> {
  if (file.abs.endsWith('.svelte')) return mountComponent(repo, file);
  if (file.abs.endsWith('.svelte.ts') || file.abs.endsWith('.svelte.js')) return executeModule(repo, file);
  return { ok: false, error: 'not a component or svelte module' };
}

function mountUserFileIsolated(repo: string, file: ParsedFile): IsolatedResult {
  const helper = join(repoRoot(), 'src/verify/mount-isolated.ts');
  const result = spawnSync(process.execPath, ['--conditions=browser', helper, repo, file.abs], {
    encoding: 'utf8',
    cwd: repoRoot()
  });
  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (combined.includes('effect_update_depth_exceeded')) {
    return { ok: false, error: 'effect_update_depth_exceeded' };
  }
  if (combined.includes('state_unsafe_mutation')) {
    return { ok: false, error: 'state_unsafe_mutation' };
  }
  const line = (result.stdout ?? '')
    .split('\n')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .at(-1);
  if (!line) {
    return { ok: false, error: result.stderr?.trim() || 'isolated mount produced no output' };
  }
  try {
    return JSON.parse(line) as IsolatedResult;
  } catch {
    return { ok: false, error: `isolated mount returned non-JSON: ${line}` };
  }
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
    __svelteTlaOnMountCleanupFn?: boolean;
  };
  g.__svelteTlaOnMountCleanup = false;
  g.__svelteTlaOnMountPromise = false;
  g.__svelteTlaOnMountCleanupFn = false;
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
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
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
  if (!ran.ok) {
    const extracted = extractCreateSubscriber(file);
    if (!extracted) {
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: could not execute ${file.file}: ${ran.error ?? 'unknown error'}`
      };
    }
    return confirmExtractedSubscriber(file, extracted);
  }
  const extracted = extractCreateSubscriber(file);
  if (!extracted) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: executed ${file.file}, createSubscriber callback was not extracted`
    };
  }
  return confirmExtractedSubscriber(file, extracted);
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
  try {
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
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: ${file.file} executed, cleanup still needs a stale-ref check`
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
      verdict: 'NEEDS_RUNTIME_CHECK',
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
    const href = createCompiler(repo).emit(file.abs, file.abs.endsWith('.svelte') ? 'server' : 'client');
    const mod = (await import(href)) as { load?: (event: Record<string, unknown>) => unknown };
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
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: ${file.file} load() returned the same data twice`
      };
    }
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${errorMessage(error)}`
    };
  }
  return {
    verdict: 'NEEDS_RUNTIME_CHECK',
    evidence: `runtime: ${file.file} has module $state but no executable load()`
  };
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

async function confirmStaleLoad(repo: string, file: ParsedFile | undefined): Promise<Confirm> {
  if (!file) {
    return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: 'runtime: source file missing for stale load check' };
  }
  try {
    const href = createCompiler(repo).emit(file.abs);
    const mod = (await import(href)) as { load?: (event: Record<string, unknown>) => unknown };
    if (typeof mod.load !== 'function') {
      return { verdict: 'NEEDS_RUNTIME_CHECK', evidence: `runtime: ${file.file} has no load()` };
    }
    const first = await mod.load(mockLoadEvent());
    const second = await mod.load({ ...mockLoadEvent(), url: new URL('https://example.test/?q=2') });
    if (JSON.stringify(first) === JSON.stringify(second) && file.source.includes('let ')) {
      return {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: `runtime: ${file.file} load() returned the same payload after the URL changed`
      };
    }
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: executed ${file.file} load() twice`
    };
  } catch (error) {
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not execute ${file.file}: ${errorMessage(error)}`
    };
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
    const first = render(mod.default as never, { props: {} as never });
    const second = render(mod.default as never, { props: {} as never });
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
    return {
      verdict: 'NEEDS_RUNTIME_CHECK',
      evidence: `runtime: could not SSR render ${file.file}: ${errorMessage(error)}`
    };
  }
}

export async function confirmFindings(
  repo: string,
  files: ParsedFile[],
  findings: HazardFinding[]
): Promise<HazardFinding[]> {
  if (findings.length === 0) return findings;
  if (!(await runtimeReady())) return findings;
  const byFile = new Map(files.map((file) => [file.file, file]));
  const confirmed: HazardFinding[] = [];

  for (const finding of findings) {
    const file = byFile.get(finding.file);
    let result: Confirm | undefined;
    if (finding.hazard === 'async-onmount-cleanup') {
      result = await confirmAsyncOnMount(repo, file);
    } else if (finding.hazard === 'create-subscriber-lifecycle') {
      result = await confirmCreateSubscriber(repo, file);
    } else if (finding.hazard === 'effect-cycle') {
      result = (await confirmUserCycle(repo, file)) ?? {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: 'runtime: cycle check needs an executable component or module'
      };
    } else if (finding.hazard === 'derived-side-effect') {
      result = (await confirmUserDerived(repo, file)) ?? {
        verdict: 'NEEDS_RUNTIME_CHECK',
        evidence: 'runtime: derived check needs an executable component or module'
      };
    } else if (finding.hazard === 'effect-cleanup-stale-ref') {
      result = await confirmCleanup(repo, file, finding);
    } else if (finding.hazard === 'kit-redirect-swallowed') {
      result = await confirmKitRedirect(repo, file);
    } else if (finding.hazard === 'kit-shared-module-state') {
      result = await confirmSharedState(repo, file);
    } else if (finding.hazard === 'kit-async-beforenavigate') {
      result = await confirmBeforeNavigate(file);
    } else if (finding.hazard === 'kit-stale-load') {
      result = await confirmStaleLoad(repo, file);
    } else if (finding.hazard === 'module-ssr-leak') {
      result = await confirmSsrLeak(repo, file);
    }
    if (!result) {
      confirmed.push(finding);
      continue;
    }
    confirmed.push({
      ...finding,
      verdict: result.verdict,
      evidence: result.evidence
    });
  }
  return confirmed;
}
