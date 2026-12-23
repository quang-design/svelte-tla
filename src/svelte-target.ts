import { createRequire } from 'node:module';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export type PackageTarget = {
  name: string;
  root: string;
  version: string;
  source: 'pin' | 'path' | 'env';
};

type ExportMap = Record<string, unknown>;

let svelteOverride: string | undefined;
let kitOverride: string | undefined;
let svelteTargetCache: PackageTarget | undefined;
let kitTargetCache: PackageTarget | undefined;

const requireFromHere = createRequire(import.meta.url);

function repoRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

function pinRoot(name: string): string {
  const nested = join(repoRoot(), 'node_modules', name);
  if (existsSync(join(nested, 'package.json'))) return nested;
  try {
    return dirname(requireFromHere.resolve(`${name}/package.json`));
  } catch {
    return nested;
  }
}

function readPkg(root: string): { name?: string; version?: string; exports?: ExportMap } {
  return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    name?: string;
    version?: string;
    exports?: ExportMap;
  };
}

function normalizeRoot(path: string): string {
  const abs = isAbsolute(path) ? path : resolve(process.cwd(), path);
  if (!existsSync(join(abs, 'package.json'))) {
    throw new Error(`package.json missing at ${abs}`);
  }
  return realpathSync(abs);
}

export function configureTargets(opts: { sveltePath?: string; kitPath?: string } = {}): void {
  const envSvelte = process.env.SVELTE_TLA_SVELTE_PATH?.trim();
  const envKit = process.env.SVELTE_TLA_KIT_PATH?.trim();
  svelteOverride = opts.sveltePath?.trim() || envSvelte || undefined;
  kitOverride = opts.kitPath?.trim() || envKit || undefined;
  svelteTargetCache = undefined;
  kitTargetCache = undefined;
  if (svelteOverride) {
    const root = normalizeRoot(svelteOverride);
    const pkg = readPkg(root);
    if (pkg.name !== 'svelte') {
      throw new Error(`--svelte-path must point at package name "svelte" (got ${pkg.name ?? 'unknown'} at ${root})`);
    }
    svelteOverride = root;
    process.env.SVELTE_TLA_SVELTE_PATH = root;
  }
  if (kitOverride) {
    const root = normalizeRoot(kitOverride);
    const pkg = readPkg(root);
    if (pkg.name !== '@sveltejs/kit') {
      throw new Error(`--kit-path must point at package name "@sveltejs/kit" (got ${pkg.name ?? 'unknown'} at ${root})`);
    }
    kitOverride = root;
    process.env.SVELTE_TLA_KIT_PATH = root;
  }
}

function targetFor(
  name: 'svelte' | '@sveltejs/kit',
  override: string | undefined,
  envKey: string,
  cache: PackageTarget | undefined,
  setCache: (t: PackageTarget) => void
): PackageTarget {
  if (cache) return cache;
  const env = process.env[envKey]?.trim();
  const path = override || env;
  if (path) {
    const root = normalizeRoot(path);
    const pkg = readPkg(root);
    if (pkg.name !== name) {
      throw new Error(`${name} path must be package "${name}" (got ${pkg.name ?? 'unknown'} at ${root})`);
    }
    const t: PackageTarget = {
      name,
      root,
      version: pkg.version ?? 'unknown',
      source: override ? 'path' : 'env'
    };
    setCache(t);
    return t;
  }
  const root = pinRoot(name);
  const pkg = readPkg(root);
  const t: PackageTarget = {
    name,
    root,
    version: pkg.version ?? 'unknown',
    source: 'pin'
  };
  setCache(t);
  return t;
}

export function getSvelteTarget(): PackageTarget {
  return targetFor('svelte', svelteOverride, 'SVELTE_TLA_SVELTE_PATH', svelteTargetCache, (t) => {
    svelteTargetCache = t;
  });
}

export function getKitTarget(): PackageTarget {
  return targetFor('@sveltejs/kit', kitOverride, 'SVELTE_TLA_KIT_PATH', kitTargetCache, (t) => {
    kitTargetCache = t;
  });
}

function pickExport(entry: unknown, conditions: string[]): string | undefined {
  if (entry == null) return undefined;
  if (typeof entry === 'string') return entry;
  if (typeof entry !== 'object') return undefined;
  const map = entry as Record<string, unknown>;
  for (const condition of conditions) {
    if (condition in map) {
      const nested = pickExport(map[condition], conditions);
      if (nested) return nested;
    }
  }
  if ('default' in map) return pickExport(map.default, conditions);
  return undefined;
}

export function resolveExportFile(
  target: PackageTarget,
  subpath: string,
  mode: 'client' | 'server' = 'client'
): string {
  const pkg = readPkg(target.root);
  const key = subpath === '.' || subpath === '' ? '.' : subpath.startsWith('./') ? subpath : `./${subpath}`;
  const conditions = mode === 'client' ? ['browser', 'import', 'default'] : ['import', 'default', 'browser'];
  const exports = pkg.exports;
  let rel: string | undefined;
  if (exports && typeof exports === 'object') {
    const entry = (exports as ExportMap)[key];
    rel = pickExport(entry, conditions);
  }
  if (!rel) {
    if (key === '.') rel = mode === 'client' ? './src/index-client.js' : './src/index-server.js';
    else rel = `${key}.js`;
  }
  const file = join(target.root, rel.replace(/^\.\//, ''));
  if (!existsSync(file)) {
    throw new Error(`export ${key} resolved to missing file ${file}`);
  }
  return file;
}

export function resolveExportHref(
  target: PackageTarget,
  subpath: string,
  mode: 'client' | 'server' = 'client'
): string {
  return pathToFileURL(resolveExportFile(target, subpath, mode)).href;
}

export function rewritePackageImports(
  code: string,
  packageName: string,
  target: PackageTarget,
  mode: 'client' | 'server'
): string {
  const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const replaceSpec = (spec: string): string => {
    const sub = spec === packageName ? '.' : `./${spec.slice(packageName.length + 1)}`;
    return resolveExportHref(target, sub, mode);
  };
  const fromRe = new RegExp(`(from\\s+|import\\s*\\()(['"])(${escaped}(?:\\/[^'"]*)?)\\2`, 'g');
  let out = code.replace(fromRe, (_full, prefix: string, quote: string, spec: string) => {
    return `${prefix}${quote}${replaceSpec(spec)}${quote}`;
  });
  const sideRe = new RegExp(`(import\\s*)(['"])(${escaped}(?:\\/[^'"]*)?)\\2`, 'g');
  out = out.replace(sideRe, (_full, prefix: string, quote: string, spec: string) => {
    return `${prefix}${quote}${replaceSpec(spec)}${quote}`;
  });
  return out;
}

export function rewriteRuntimeImports(code: string, mode: 'client' | 'server' = 'client'): string {
  let out = code;
  const svelte = getSvelteTarget();
  if (svelte.source !== 'pin') {
    out = rewritePackageImports(out, 'svelte', svelte, mode);
  }
  const kit = getKitTarget();
  if (kit.source !== 'pin') {
    out = rewritePackageImports(out, '@sveltejs/kit', kit, mode);
  }
  return out;
}
