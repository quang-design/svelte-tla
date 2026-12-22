import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile, compileModule } from 'svelte/compiler';
import { repoRoot } from '../models.ts';

let seq = 0;

export function compileClientModule(source: string, name: string): string {
  const dir = join(repoRoot(), '.cache', 'compiled');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const result = compileModule(source, {
    filename: `${name}.svelte.js`,
    generate: 'client',
    dev: false
  });
  seq += 1;
  const file = join(dir, `${name}-${seq}.js`);
  writeFileSync(file, result.js.code);
  return pathToFileURL(file).href;
}

export async function loadClientModule<T>(source: string, name: string): Promise<T> {
  const href = compileClientModule(source, name);
  return (await import(href)) as T;
}

export function compileClientComponent(source: string, name: string): string {
  const dir = join(repoRoot(), '.cache', 'compiled');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const result = compile(source, {
    filename: `${name}.svelte`,
    generate: 'client',
    dev: false
  });
  seq += 1;
  const file = join(dir, `${name}-${seq}.js`);
  writeFileSync(file, result.js.code);
  return pathToFileURL(file).href;
}

export async function loadClientComponent<T>(source: string, name: string): Promise<T> {
  const href = compileClientComponent(source, name);
  return (await import(href)) as T;
}

export function compileServerModule(source: string, name: string): string {
  const dir = join(repoRoot(), '.cache', 'compiled');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const result = compileModule(source, {
    filename: `${name}.svelte.js`,
    generate: 'server',
    dev: false
  });
  seq += 1;
  const file = join(dir, `${name}-${seq}.js`);
  writeFileSync(file, result.js.code);
  return pathToFileURL(file).href;
}

export function compileServerComponent(source: string, name: string): string {
  const dir = join(repoRoot(), '.cache', 'compiled');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const result = compile(source, {
    filename: `${name}.svelte`,
    generate: 'server',
    dev: false
  });
  seq += 1;
  const file = join(dir, `${name}-${seq}.js`);
  writeFileSync(file, result.js.code);
  return pathToFileURL(file).href;
}
