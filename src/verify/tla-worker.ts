import { check, compile } from 'tla';
import { parentPort } from 'node:worker_threads';

type Payload = { source: string; fileName: string };

async function run(payload: Payload): Promise<void> {
  try {
    const compiled = await compile({ source: payload.source, fileName: payload.fileName });
    const result = await check({
      source: compiled.source,
      config: compiled.config,
      loadModule: compiled.loadModule,
      preparedModules: compiled.preparedModules,
      onPrint: () => {}
    });
    parentPort?.postMessage({ ok: true, result });
  } catch (error) {
    parentPort?.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    });
  }
}

parentPort?.on('message', (payload: Payload) => {
  void run(payload);
});
