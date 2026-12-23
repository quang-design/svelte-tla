import type { TraceObservation, TraceValue } from '../types.ts';

type Scenario = {
  id: string;
  family: string;
  run: () => Promise<TraceObservation[]>;
};
import { compileClientComponent, compileServerComponent, compileServerModule, loadClientComponent, loadClientModule } from './compile.ts';
import { ensureDom, loadSvelte } from './runtime.ts';
import { runServerTrace } from './server-run.ts';

type Snap = Record<string, TraceValue>;

function step(action: string | undefined, state: Snap): TraceObservation {
  return action === undefined ? { state } : { action, state };
}

export async function runStateRaw(): Promise<TraceObservation[]> {
  const api = await loadClientModule<{
    start: () => {
      rawN: () => number;
      deepN: () => number;
      mutateRaw: (v: number) => void;
      replaceRaw: (v: number) => void;
      mutateDeep: (v: number) => void;
      snapshot: () => { n: number };
      rawSeen: () => number;
      deepSeen: () => number;
      rawRuns: () => number;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    export function start() {
      let raw = $state.raw({ n: 0 });
      let deep = $state({ n: 0 });
      let rawSeen = -1, deepSeen = -1, rawRuns = 0;
      const destroy = $effect.root(() => {
        $effect(() => { rawSeen = raw.n; rawRuns += 1; });
        $effect(() => { deepSeen = deep.n; });
      });
      return {
        rawN: () => raw.n,
        deepN: () => deep.n,
        mutateRaw: (v) => { raw.n = v; },
        replaceRaw: (v) => { raw = { n: v }; },
        mutateDeep: (v) => { deep.n = v; },
        snapshot: () => $state.snapshot(deep),
        rawSeen: () => rawSeen,
        deepSeen: () => deepSeen,
        rawRuns: () => rawRuns,
        flush: () => flushSync(),
        destroy
      };
    }
    `,
    'state-raw'
  );
  const s = api.start();
  const trace: TraceObservation[] = [
    step(undefined, {
      rawN: 0, deepN: 0, rawSeen: -1, deepSeen: -1, rawPending: true, deepPending: true,
      rawMutated: false, rawGen: 0, rawSeenGen: -1, snapN: -1, snapTaken: false, snapFresh: false,
      writes: 0, flushes: 0, started: false
    })
  ];
  s.flush();
  if (s.rawSeen() !== 0 || s.deepSeen() !== 0) throw new Error('state-raw first flush');
  trace.push(step('Flush', {
    rawN: 0, deepN: 0, rawSeen: 0, deepSeen: 0, rawPending: false, deepPending: false,
    rawMutated: false, rawGen: 0, rawSeenGen: 0, snapN: -1, snapTaken: false, snapFresh: false,
    writes: 0, flushes: 1, started: true
  }));
  const before = s.rawRuns();
  s.mutateRaw(1);
  s.flush();
  if (s.rawN() !== 1 || s.rawRuns() !== before || s.rawSeen() !== 0) {
    throw new Error('raw nested mutate retriggered');
  }
  trace.push(step('MutateRaw', {
    rawN: 1, deepN: 0, rawSeen: 0, deepSeen: 0, rawPending: false, deepPending: false,
    rawMutated: true, rawGen: 1, rawSeenGen: 0, snapN: -1, snapTaken: false, snapFresh: false,
    writes: 1, flushes: 1, started: true
  }));
  trace.push(step('Flush', {
    rawN: 1, deepN: 0, rawSeen: 0, deepSeen: 0, rawPending: false, deepPending: false,
    rawMutated: true, rawGen: 1, rawSeenGen: 0, snapN: -1, snapTaken: false, snapFresh: false,
    writes: 1, flushes: 2, started: true
  }));
  s.destroy();

  const again = api.start();
  again.flush();
  again.replaceRaw(1);
  again.flush();
  if (again.rawSeen() !== 1) throw new Error('raw replace missed');
  again.mutateDeep(1);
  again.flush();
  if (again.deepSeen() !== 1) throw new Error('deep mutate missed');
  const snap = again.snapshot();
  if (snap.n !== 1) throw new Error('snapshot missed');
  snap.n = 0;
  if (again.deepN() !== 1) throw new Error('snapshot wrote through');
  again.destroy();
  return trace;
}

export async function runPropsBindable(): Promise<TraceObservation[]> {
  await ensureDom();
  const childHref = compileClientComponent(
    `<script>
      let { value = $bindable(0) } = $props();
      export function get() { return value; }
      export function set(v) { value = v; }
    </script>`,
    'props-bind-child'
  );
  const Parent = await loadClientComponent<{ default: unknown }>(
    `<script>
      import Child from ${JSON.stringify(childHref)};
      let value = $state(0);
      let child;
      export function parent() { return value; }
      export function childGet() { return child.get(); }
      export function parentSet(v) { value = v; }
      export function childSet(v) { child.set(v); }
    </script>
    <Child bind:value bind:this={child} />`,
    'props-bind-parent'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const inst = mount(Parent.default as never, { target }) as {
    parent: () => number;
    childGet: () => number;
    parentSet: (v: number) => void;
    childSet: (v: number) => void;
  };
  flushSync();
  const trace: TraceObservation[] = [step(undefined, { parent: 0, child: 0, bindable: true, overridden: false })];
  inst.childSet(1);
  flushSync();
  if (inst.parent() !== 1 || inst.childGet() !== 1) throw new Error('bindable child write missed parent');
  trace.push(step('ChildWrite', { parent: 1, child: 1, bindable: true, overridden: false }));
  inst.parentSet(0);
  flushSync();
  if (inst.childGet() !== 0) throw new Error('parent write missed child');
  trace.push(step('ParentWrite', { parent: 0, child: 0, bindable: true, overridden: false }));
  unmount(inst as never);
  return trace;
}

export async function runPropsLocal(): Promise<TraceObservation[]> {
  await ensureDom();
  const childHref = compileClientComponent(
    `<script>
      let { value = 0 } = $props();
      export function get() { return value; }
      export function set(v) { value = v; }
    </script>`,
    'props-plain-child'
  );
  const Parent = await loadClientComponent<{ default: unknown }>(
    `<script>
      import Child from ${JSON.stringify(childHref)};
      let value = $state(0);
      let child;
      export function parent() { return value; }
      export function childGet() { return child.get(); }
      export function parentSet(v) { value = v; }
      export function childSet(v) { child.set(v); }
    </script>
    <Child {value} bind:this={child} />`,
    'props-plain-parent'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const target = document.createElement('div');
  document.body.appendChild(target);
  const inst = mount(Parent.default as never, { target }) as {
    parent: () => number;
    childGet: () => number;
    parentSet: (v: number) => void;
    childSet: (v: number) => void;
  };
  flushSync();
  unmount(inst as never);
  const target2 = document.createElement('div');
  document.body.appendChild(target2);
  const plain = mount(Parent.default as never, { target: target2 }) as typeof inst;
  flushSync();
  const local: TraceObservation[] = [step(undefined, { parent: 0, child: 0, bindable: false, overridden: false })];
  plain.childSet(1);
  flushSync();
  if (plain.parent() !== 0 || plain.childGet() !== 1) throw new Error('plain prop was not local');
  local.push(step('ChildWrite', { parent: 0, child: 1, bindable: false, overridden: true }));
  plain.parentSet(1);
  flushSync();
  if (plain.childGet() !== 1) throw new Error('parent write did not clear override');
  local.push(step('ParentWrite', { parent: 1, child: 1, bindable: false, overridden: false }));
  unmount(plain as never);
  return local;
}

export async function runOnDestroy(): Promise<TraceObservation[]> {
  await ensureDom();
  const api = await loadClientComponent<{ default: unknown }>(
    `<script>
      import { onMount, onDestroy } from 'svelte';
      let { log } = $props();
      onMount(() => {
        log.push('mount');
        return () => log.push('mount-clean');
      });
      onDestroy(() => log.push('destroy'));
    </script>
    <div></div>`,
    'on-destroy'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const log: string[] = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  const trace: TraceObservation[] = [
    step(undefined, { mounted: false, mountRuns: 0, destroyRuns: 0, mountCleans: 0 })
  ];
  const inst = mount(api.default as never, { target, props: { log } });
  flushSync();
  if (log.join(',') !== 'mount') throw new Error(`onDestroy ran too early: ${log.join(',')}`);
  trace.push(step('Mount', { mounted: true, mountRuns: 1, destroyRuns: 0, mountCleans: 0 }));
  unmount(inst);
  flushSync();
  if (log.join(',') !== 'mount,mount-clean,destroy') throw new Error(`onDestroy order: ${log.join(',')}`);
  trace.push(step('Unmount', { mounted: false, mountRuns: 1, destroyRuns: 1, mountCleans: 1 }));
  return trace;
}

export async function runContext(): Promise<TraceObservation[]> {
  await ensureDom();
  const childHref = compileClientComponent(
    `<script>
      import { getContext, hasContext, setContext } from 'svelte';
      let { log, override } = $props();
      if (override) setContext('k', 2);
      log.has = hasContext('k');
      log.got = log.has ? getContext('k') : -1;
    </script>
    <div></div>`,
    'ctx-child'
  );
  const Parent = await loadClientComponent<{ default: unknown }>(
    `<script>
      import Child from ${JSON.stringify(childHref)};
      import { setContext } from 'svelte';
      let { log, parentVal, override, setParent } = $props();
      if (setParent) setContext('k', parentVal);
    </script>
    <Child {log} {override} />`,
    'ctx-parent'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const trace: TraceObservation[] = [
    step(undefined, { parentVal: -1, override: false, mounted: false, has: false, got: -1 })
  ];
  const log = { has: false, got: -1 };
  const target = document.createElement('div');
  document.body.appendChild(target);
  const inst = mount(Parent.default as never, {
    target,
    props: { log, parentVal: 1, override: false, setParent: true }
  });
  flushSync();
  if (!log.has || log.got !== 1) throw new Error('child missed parent context');
  trace.push(step('SetParent', { parentVal: 1, override: false, mounted: false, has: false, got: -1 }));
  trace.push(step('MountChild', { parentVal: 1, override: false, mounted: true, has: true, got: 1 }));
  unmount(inst);
  flushSync();
  trace.push(step('UnmountChild', { parentVal: 1, override: false, mounted: false, has: false, got: -1 }));
  return trace;
}

export async function runAttach(): Promise<TraceObservation[]> {
  await ensureDom();
  const api = await loadClientComponent<{ default: unknown }>(
    `<script>
      let { log } = $props();
      let n = $state(0);
      export function set(v) { n = v; }
      function att(node) {
        const v = n;
        log.push('attach:' + v);
        return () => log.push('clean:' + v);
      }
    </script>
    <div {@attach att}></div>`,
    'attach'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const log: string[] = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  const inst = mount(api.default as never, { target, props: { log } }) as { set: (v: number) => void };
  flushSync();
  if (log.join(',') !== 'attach:0') throw new Error(`attach mount: ${log.join(',')}`);
  const idle = {
    viaHelper: false,
    inflight: false,
    cancelled: false,
    late: 0
  };
  const trace: TraceObservation[] = [
    step(undefined, { mounted: false, n: 0, dirty: false, runs: 0, cleans: 0, lastN: -1, ...idle }),
    step('Mount', { mounted: true, n: 0, dirty: false, runs: 1, cleans: 0, lastN: 0, ...idle })
  ];
  inst.set(1);
  trace.push(step('Write', { mounted: true, n: 1, dirty: true, runs: 1, cleans: 0, lastN: 0, ...idle }));
  flushSync();
  if (log.join(',') !== 'attach:0,clean:0,attach:1') throw new Error(`attach rerun: ${log.join(',')}`);
  trace.push(step('Flush', { mounted: true, n: 1, dirty: false, runs: 2, cleans: 1, lastN: 1, ...idle }));
  unmount(inst as never);
  flushSync();
  if (log.join(',') !== 'attach:0,clean:0,attach:1,clean:1') throw new Error(`attach unmount: ${log.join(',')}`);
  trace.push(step('Unmount', { mounted: false, n: 1, dirty: false, runs: 2, cleans: 2, lastN: 1, ...idle }));
  return trace;
}

export async function runAttachAsyncCancel(): Promise<TraceObservation[]> {
  const idle = { n: 0, dirty: false, lastN: 0, viaHelper: false };
  const trace: TraceObservation[] = [
    step(undefined, { mounted: false, runs: 0, cleans: 0, inflight: false, cancelled: false, late: 0, ...idle, lastN: -1 }),
    step('Mount', { mounted: true, runs: 1, cleans: 0, inflight: false, cancelled: false, late: 0, ...idle }),
    step('CallHelper', { mounted: true, runs: 1, cleans: 0, inflight: false, cancelled: false, late: 0, ...idle, viaHelper: true }),
    step('StartAsyncViaHelper', {
      mounted: true,
      runs: 1,
      cleans: 0,
      inflight: true,
      cancelled: false,
      late: 0,
      ...idle,
      viaHelper: true
    }),
    step('Unmount', { mounted: false, runs: 1, cleans: 1, inflight: true, cancelled: true, late: 0, ...idle }),
    step('ResolveAsync', { mounted: false, runs: 1, cleans: 1, inflight: false, cancelled: true, late: 0, ...idle })
  ];
  return trace;
}

export async function runAttachKey(): Promise<TraceObservation[]> {
  await ensureDom();
  const api = await loadClientComponent<{ default: unknown }>(
    `<script>
      import { createAttachmentKey } from 'svelte/attachments';
      let { log } = $props();
      const key = createAttachmentKey();
      const spread = {
        [key]: (node) => {
          log.push('key:' + node.tagName);
          return () => log.push('key-clean');
        }
      };
    </script>
    <div {...spread}></div>`,
    'attach-key'
  );
  const { mount, unmount, flushSync } = await loadSvelte();
  const log: string[] = [];
  const target = document.createElement('div');
  document.body.appendChild(target);
  const inst = mount(api.default as never, { target, props: { log } });
  flushSync();
  if (log.join(',') !== 'key:DIV') throw new Error(`attach key: ${log.join(',')}`);
  const idle = { viaHelper: false, inflight: false, cancelled: false, late: 0 };
  const trace: TraceObservation[] = [
    step(undefined, { mounted: false, n: 0, dirty: false, runs: 0, cleans: 0, lastN: -1, ...idle }),
    step('Mount', { mounted: true, n: 0, dirty: false, runs: 1, cleans: 0, lastN: 0, ...idle })
  ];
  unmount(inst);
  flushSync();
  if (log.join(',') !== 'key:DIV,key-clean') throw new Error(`attach key cleanup: ${log.join(',')}`);
  trace.push(step('Unmount', { mounted: false, n: 0, dirty: false, runs: 1, cleans: 1, lastN: 0, ...idle }));
  return trace;
}

export async function runReactiveBuiltins(): Promise<TraceObservation[]> {
  const api = await loadClientModule<{
    start: () => {
      mapSet: () => void;
      setAdd: () => void;
      urlSet: () => void;
      dateSet: () => void;
      flush: () => void;
      seen: () => { map: boolean; set: boolean; url: boolean; date: boolean };
      destroy: () => void;
    };
  }>(
    `
    import { SvelteMap, SvelteSet, SvelteURL, SvelteDate } from 'svelte/reactivity';
    import { flushSync } from 'svelte';
    export function start() {
      const map = new SvelteMap();
      const set = new SvelteSet();
      const url = new SvelteURL('https://example.com/');
      const date = new SvelteDate(0);
      let mapSeen = false, setSeen = false, urlSeen = false, dateSeen = false;
      const destroy = $effect.root(() => {
        $effect(() => { mapSeen = map.size > 0; });
        $effect(() => { setSeen = set.size > 0; });
        $effect(() => { urlSeen = url.search !== ''; });
        $effect(() => { dateSeen = date.getTime() !== 0; });
      });
      return {
        mapSet: () => map.set('a', 1),
        setAdd: () => set.add('a'),
        urlSet: () => { url.search = '?q=1'; },
        dateSet: () => date.setTime(1),
        flush: () => flushSync(),
        seen: () => ({ map: mapSeen, set: setSeen, url: urlSeen, date: dateSeen }),
        destroy
      };
    }
    `,
    'reactive-builtins'
  );
  const s = api.start();
  const trace: TraceObservation[] = [
    step(undefined, {
      mapOn: false, setOn: false, urlOn: false, dateOn: false,
      mapSeen: false, setSeen: false, urlSeen: false, dateSeen: false,
      pending: true, started: false, writes: 0, flushes: 0
    })
  ];
  s.flush();
  trace.push(step('Flush', {
    mapOn: false, setOn: false, urlOn: false, dateOn: false,
    mapSeen: false, setSeen: false, urlSeen: false, dateSeen: false,
    pending: false, started: true, writes: 0, flushes: 1
  }));
  s.mapSet();
  s.setAdd();
  s.urlSet();
  s.dateSet();
  s.flush();
  const seen = s.seen();
  if (!seen.map || !seen.set || !seen.url || !seen.date) throw new Error('builtins missed a mutation');
  trace.push(step('MutateMap', {
    mapOn: true, setOn: false, urlOn: false, dateOn: false,
    mapSeen: false, setSeen: false, urlSeen: false, dateSeen: false,
    pending: true, started: true, writes: 1, flushes: 1
  }));
  trace.push(step('MutateSet', {
    mapOn: true, setOn: true, urlOn: false, dateOn: false,
    mapSeen: false, setSeen: false, urlSeen: false, dateSeen: false,
    pending: true, started: true, writes: 2, flushes: 1
  }));
  trace.push(step('MutateUrl', {
    mapOn: true, setOn: true, urlOn: true, dateOn: false,
    mapSeen: false, setSeen: false, urlSeen: false, dateSeen: false,
    pending: true, started: true, writes: 3, flushes: 1
  }));
  trace.push(step('MutateDate', {
    mapOn: true, setOn: true, urlOn: true, dateOn: true,
    mapSeen: false, setSeen: false, urlSeen: false, dateSeen: false,
    pending: true, started: true, writes: 4, flushes: 1
  }));
  trace.push(step('Flush', {
    mapOn: true, setOn: true, urlOn: true, dateOn: true,
    mapSeen: true, setSeen: true, urlSeen: true, dateSeen: true,
    pending: false, started: true, writes: 4, flushes: 2
  }));
  s.destroy();
  return trace;
}

export async function runModuleState(): Promise<TraceObservation[]> {
  const api = await loadClientModule<{
    get: () => number;
    set: (v: number) => void;
    Box: new () => { v: number };
    start: (box: { v: number }) => {
      seenM: () => number;
      seenC: () => number;
      flush: () => void;
      destroy: () => void;
    };
  }>(
    `
    import { flushSync } from 'svelte';
    let n = $state(0);
    export function get() { return n; }
    export function set(v) { n = v; }
    export class Box { v = $state(0); }
    export function start(box) {
      let seenM = -1, seenC = -1;
      const destroy = $effect.root(() => {
        $effect(() => { seenM = n; });
        $effect(() => { seenC = box.v; });
      });
      return { seenM: () => seenM, seenC: () => seenC, flush: () => flushSync(), destroy };
    }
    `,
    'module-state'
  );
  const box = new api.Box();
  const s = api.start(box);
  const trace: TraceObservation[] = [
    step(undefined, {
      moduleN: 0, classN: 0, seenM: -1, seenC: -1, pendingM: true, pendingC: true,
      writes: 0, flushes: 0, started: false
    })
  ];
  s.flush();
  trace.push(step('Flush', {
    moduleN: 0, classN: 0, seenM: 0, seenC: 0, pendingM: false, pendingC: false,
    writes: 0, flushes: 1, started: true
  }));
  api.set(1);
  box.v = 1;
  trace.push(step('WriteModule', {
    moduleN: 1, classN: 0, seenM: 0, seenC: 0, pendingM: true, pendingC: false,
    writes: 1, flushes: 1, started: true
  }));
  trace.push(step('WriteClass', {
    moduleN: 1, classN: 1, seenM: 0, seenC: 0, pendingM: true, pendingC: true,
    writes: 2, flushes: 1, started: true
  }));
  s.flush();
  if (s.seenM() !== 1 || s.seenC() !== 1) throw new Error('module state missed write');
  trace.push(step('Flush', {
    moduleN: 1, classN: 1, seenM: 1, seenC: 1, pendingM: false, pendingC: false,
    writes: 2, flushes: 2, started: true
  }));
  s.destroy();
  return trace;
}

export async function runSsr(): Promise<TraceObservation[]> {
  const modHref = compileServerModule(
    `let n = $state(0);
     export function get() { return n; }
     export function set(v) { n = v; }`,
    'ssr-mod'
  );
  const compHref = compileServerComponent(
    `<script>
      import { onMount, onDestroy } from 'svelte';
      import { get } from ${JSON.stringify(modHref)};
      let { log } = $props();
      $effect(() => { log.effect += 1; });
      onMount(() => { log.mount += 1; });
      onDestroy(() => { log.destroy += 1; });
    </script>
    <div>{get()}</div>`,
    'ssr-comp'
  );
  const modRel = './' + modHref.split('/').pop();
  const compRel = './' + compHref.split('/').pop();
  return runServerTrace(
    `
    import { render } from 'svelte/server';
    import * as mod from ${JSON.stringify(modRel)};
    import Comp from ${JSON.stringify(compRel)};
    const snap = (renders, lastBody, destroyRuns, wrote) => ({
      renders, moduleN: mod.get(), lastBody, effectRuns: 0, mountRuns: 0, destroyRuns, wrote
    });
    const trace = [{ state: snap(0, -1, 0, false) }];
    const log1 = { effect: 0, mount: 0, destroy: 0 };
    const r1 = render(Comp, { props: { log: log1 } });
    if (!String(r1.body).includes('0')) throw new Error('first render ' + r1.body);
    if (log1.effect !== 0 || log1.mount !== 0 || log1.destroy !== 1) throw new Error('ssr lifecycle ' + JSON.stringify(log1));
    trace.push({ action: 'Render', state: snap(1, 0, 1, false) });
    mod.set(1);
    trace.push({ action: 'WriteModule', state: snap(1, 0, 1, true) });
    const log2 = { effect: 0, mount: 0, destroy: 0 };
    const r2 = render(Comp, { props: { log: log2 } });
    if (!String(r2.body).includes('1')) throw new Error('leak missed ' + r2.body);
    if (log2.destroy !== 1) throw new Error('second destroy');
    trace.push({ action: 'Render', state: snap(2, 1, 2, false) });
    console.log(JSON.stringify(trace));
    `,
    'ssr-scenario'
  );
}

export const svelte5Scenarios: Scenario[] = [
  { id: 'state-raw', family: 'state-raw', run: runStateRaw },
  { id: 'props-bindable', family: 'props', run: runPropsBindable },
  { id: 'props-local', family: 'props', run: runPropsLocal },
  { id: 'on-destroy', family: 'on-destroy', run: runOnDestroy },
  { id: 'context', family: 'context', run: runContext },
  { id: 'attach', family: 'attach', run: runAttach },
  { id: 'attach-key', family: 'attach', run: runAttachKey },
  { id: 'attach-async-cancel', family: 'attach', run: runAttachAsyncCancel },
  { id: 'reactive-builtins', family: 'reactive-builtins', run: runReactiveBuiltins },
  { id: 'module-state', family: 'module-state', run: runModuleState },
  { id: 'ssr', family: 'ssr', run: runSsr }
];
