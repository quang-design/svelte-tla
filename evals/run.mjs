#!/usr/bin/env node
import { register } from 'tsx/esm/api';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

register();
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(pathToFileURL(join(root, 'src', 'eval', 'run.ts')).href);
process.exit(mod.runEval(process.argv.slice(2)));
