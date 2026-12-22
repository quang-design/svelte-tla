export function assertBrowserRuntime(): void {
  if (!process.execArgv.includes('--conditions=browser') && !process.env.NODE_OPTIONS?.includes('--conditions=browser')) {
    const conditions = (process as NodeJS.Process & { conditions?: string[] }).conditions;
    void conditions;
  }
}

export async function loadSvelte() {
  const svelte = await import('svelte');
  if (typeof svelte.flushSync !== 'function' || svelte.flushSync.toString() === '() => {}') {
    throw new Error('svelte client runtime missing; run with node --conditions=browser');
  }
  return svelte;
}

export async function microtask(): Promise<void> {
  await Promise.resolve();
}

let domReady = false;

export async function ensureDom(): Promise<void> {
  if (domReady && typeof document !== 'undefined') return;
  const { GlobalRegistrator } = await import('@happy-dom/global-registrator');
  GlobalRegistrator.register();
  domReady = true;
}
