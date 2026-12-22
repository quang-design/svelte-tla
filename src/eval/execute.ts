import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { createCompiler } from './compile-repo.ts';

export type ExecuteResult = {
  file: string;
  status: 'executed' | 'unsupported';
  notes: string;
};

const NAMED: Record<string, Array<{ file: string; props?: Record<string, unknown> }>> = {
  'quang.design': [
    { file: 'src/routes/engineer/minesweeper/Minesweeper.svelte' },
    {
      file: 'src/lib/components/markdown/code-block.svelte',
      props: { class: 'language-js', text: 'const x = 1' }
    },
    { file: 'src/lib/components/shared/subscribe.svelte' },
    {
      file: 'src/routes/engineer/telescopic/editable-text.svelte',
      props: { text: 'hello world', onTextChange() {}, onWordClick() {} }
    },
    { file: 'src/routes/engineer/microscopic/text-editor.svelte', props: { initialText: 'hello' } },
    { file: 'src/lib/components/layout/status-bar.svelte', props: { title: 'quang.design' } }
  ],
  'bluesky-client': [
    { file: 'src/routes/+page.svelte', props: { data: { feed: [] } } },
    { file: 'src/lib/components/ui/carousel/carousel.svelte' },
    { file: 'src/lib/components/nav-bar.svelte' }
  ]
};

function repoKey(checkout: string): string | undefined {
  if (checkout.includes('quang.design')) return 'quang.design';
  if (checkout.includes('bluesky-client')) return 'bluesky-client';
  if (checkout.includes('how-to-pass-reactive-props')) return 'how-to-pass-reactive-props-to-a-svelte-app';
  return undefined;
}

async function mountFile(
  checkout: string,
  file: string,
  props: Record<string, unknown> = {}
): Promise<ExecuteResult> {
  try {
    await ensureDom();
    const { mount, unmount, flushSync } = await loadSvelte();
    const href = createCompiler(checkout).emit(join(checkout, file));
    const mod = (await import(href)) as { default: unknown };
    const target = document.createElement('div');
    document.body.appendChild(target);
    const instance = mount(mod.default as never, { target, props });
    flushSync();
    const html = target.innerHTML;
    unmount(instance);
    flushSync();
    return {
      file,
      status: 'executed',
      notes: `mounted ${html.length} chars, unmounted ${target.innerHTML.length} chars`
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { file, status: 'unsupported', notes: message };
  }
}

async function runHowTo(checkout: string): Promise<ExecuteResult[]> {
  const file = 'src/main.js';
  try {
    await ensureDom();
    document.body.innerHTML = `
      <input type="text" id="externalInput" value="Hello" />
      <div id="app"></div>
    `;
    const input = document.getElementById('externalInput') as HTMLInputElement;
    let starts = 0;
    let stops = 0;
    const add = input.addEventListener.bind(input);
    const remove = input.removeEventListener.bind(input);
    input.addEventListener = ((...args: Parameters<HTMLInputElement['addEventListener']>) => {
      starts += 1;
      return add(...args);
    }) as typeof input.addEventListener;
    input.removeEventListener = ((...args: Parameters<HTMLInputElement['removeEventListener']>) => {
      stops += 1;
      return remove(...args);
    }) as typeof input.removeEventListener;

    const compiler = createCompiler(checkout);
    const appHref = compiler.emit(join(checkout, 'src/App.svelte'));
    let main = readFileSync(join(checkout, 'src/main.js'), 'utf8');
    main = main.replace("import './style.css';", '');
    main = main.replace("import App from './App.svelte';", `import App from '${appHref}';`);
    main = compiler.rewrite(join(checkout, 'src/main.js'), main);
    main = main.replace(
      'mount(App, {',
      'globalThis.__svelteTlaApp = mount(App, {'
    );
    const mainPath = join(compiler.dir, 'how-to-main.js');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(mainPath, main);
    const { flushSync, unmount } = await loadSvelte();
    await import(mainPath + '?t=' + Date.now());
    flushSync();
    if (starts < 1) throw new Error(`createSubscriber did not start on tracked read (starts=${starts})`);
    input.value = 'World';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    const app = (globalThis as { __svelteTlaApp?: unknown }).__svelteTlaApp;
    if (app === undefined) throw new Error('main.js did not mount App');
    unmount(app as never);
    flushSync();
    await Promise.resolve();
    if (stops < 1) throw new Error(`createSubscriber did not stop after unmount (stops=${stops})`);
    return [
      {
        file,
        status: 'executed',
        notes: `createSubscriber start=${starts} stop=${stops} after unmount`
      }
    ];
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [{ file, status: 'unsupported', notes: message }];
  }
}

export async function executeRepo(checkout: string): Promise<ExecuteResult[]> {
  const key = repoKey(checkout);
  if (key === 'how-to-pass-reactive-props-to-a-svelte-app') return runHowTo(checkout);
  const named = key === undefined ? [] : (NAMED[key] ?? []);
  const results: ExecuteResult[] = [];
  for (const target of named) {
    results.push(await mountFile(checkout, target.file, target.props ?? {}));
  }
  return results;
}
