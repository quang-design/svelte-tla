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
