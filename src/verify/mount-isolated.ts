import { ensureDom, loadSvelte } from '../harness/runtime.ts';
import { createCompiler } from '../eval/compile-repo.ts';

async function main(): Promise<void> {
  const repo = process.argv[2];
  const file = process.argv[3];
  if (!repo || !file) {
    console.log(JSON.stringify({ ok: false, error: 'usage: mount-isolated <repo> <file>' }));
    process.exit(1);
  }
  await ensureDom();
  const { mount, unmount, flushSync } = await loadSvelte();
  const target = document.createElement('div');
  document.body.appendChild(target);
  try {
    const href = createCompiler(repo).emit(file);
    const mod = (await import(href)) as { default: unknown };
    const instance = mount(mod.default as never, { target, props: {} });
    flushSync();
    await Promise.resolve();
    flushSync();
    unmount(instance);
    flushSync();
    target.remove();
    console.log(JSON.stringify({ ok: true }));
  } catch (error) {
    target.remove();
    const message = error instanceof Error ? error.message : String(error);
    console.log(JSON.stringify({ ok: false, error: message }));
  }
}

await main();
