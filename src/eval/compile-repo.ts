import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'acorn';
import { compile, compileModule } from 'svelte/compiler';
import { repoRoot, resolvePackageFile } from '../models.ts';
import {
  APP_ENV,
  APP_NAVIGATION,
  APP_SERVER,
  APP_STATE,
  CLSX,
  DATES,
  DEQUAL,
  EMBLA,
  EMPTY_SVELTE,
  ESM_ENV,
  FLOATING,
  ICON_SVELTE,
  LZ_STRING,
  MODE,
  PATHS,
  SONNER,
  TABBABLE,
  TOOLBELT,
  TV,
  TWMERGE,
  bitsModule,
  namedStubModule,
  runedStubModule,
  svecodocsModule,
  threeStubModule
} from './stubs.ts';

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build']);
const SOURCE_EXTS = ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js'];

type PackageJson = {
  name?: string;
  svelte?: string;
  main?: string;
  module?: string;
  exports?: unknown;
  imports?: Record<string, unknown>;
};

type AliasRule = {
  key: string;
  target: string;
  wildcard: boolean;
};

function importRe(): RegExp {
  return /(?:import|export)\s+(?:type\s+)?(?:[^'"]+from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
}

function hash(value: string): string {
  return createHash('sha1').update(value).digest('hex').slice(0, 12);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(stripJson(readFileSync(path, 'utf8'))) as unknown;
  } catch {
    return undefined;
  }
}

function stripJson(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,\s*([}\]])/g, '$1');
}

function resolveFile(base: string): string | undefined {
  const candidates = [base];
  if (base.endsWith('.js')) {
    candidates.push(base.slice(0, -3) + '.ts', base.slice(0, -3) + '.svelte.ts', base.slice(0, -3) + '.svelte');
  }
  if (base.endsWith('.ts') && !base.endsWith('.svelte.ts')) {
    candidates.push(base.slice(0, -3) + '.js');
  }
  for (const ext of SOURCE_EXTS) candidates.push(base + ext);
  for (const ext of SOURCE_EXTS) candidates.push(join(base, 'index' + ext));
  candidates.push(base + '.json', join(base, 'index.json'));
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function importNames(statement: string): string[] {
  const names: string[] = [];
  const named = /\{([^}]+)\}/.exec(statement);
  if (named?.[1]) {
    for (const part of named[1].split(',')) {
      const cleaned = part.replace(/^\s*type\s+/, '').trim();
      if (!cleaned) continue;
      const bits = cleaned.split(/\s+as\s+/);
      const local = (bits[1] ?? bits[0] ?? '').trim();
      const imported = (bits[0] ?? '').trim();
      if (imported) names.push(imported);
      if (local && local !== imported) names.push(local);
    }
  }
  return names;
}

function splitSpecifier(specifier: string): { name: string; subpath: string } {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return { name: parts.slice(0, 2).join('/'), subpath: parts.slice(2).join('/') };
  }
  const slash = specifier.indexOf('/');
  if (slash === -1) return { name: specifier, subpath: '' };
  return { name: specifier.slice(0, slash), subpath: specifier.slice(slash + 1) };
}

function splitAssetQuery(specifier: string): { bare: string; query: string } {
  const q = specifier.indexOf('?');
  if (q === -1) return { bare: specifier, query: '' };
  return { bare: specifier.slice(0, q), query: specifier.slice(q + 1) };
}

function hasQueryFlag(query: string, flag: string): boolean {
  if (!query) return false;
  return query.split('&').some((part) => part === flag || part.startsWith(flag + '='));
}

function exportTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ['svelte', 'import', 'default', 'require', 'node']) {
    const found = exportTarget(record[key]);
    if (found) return found;
  }
  return undefined;
}

export type CompileGenerate = 'client' | 'server';

export type CompileRepo = {
  dir: string;
  emit: (absPath: string, generate?: CompileGenerate) => string;
  rewrite: (fromFile: string, source: string) => string;
};

function stripTs(source: string): string {
  const bun = (globalThis as { Bun?: { Transpiler: new (opts: { loader: 'ts' }) => { transformSync: (input: string) => string } } }).Bun;
  if (bun) return new bun.Transpiler({ loader: 'ts' }).transformSync(source);
  try {
    const { execFileSync } = createRequire(import.meta.url)('node:child_process') as typeof import('node:child_process');
    return execFileSync(
      'bun',
      [
        '--eval',
        'const chunks=[];for await (const c of Bun.stdin.stream()) chunks.push(c);process.stdout.write(new Bun.Transpiler({loader:"ts"}).transformSync(Buffer.concat(chunks).toString("utf8")))'
      ],
      { input: source, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
  } catch {
    const mod = createRequire(import.meta.url)('node:module') as {
      stripTypeScriptTypes: (input: string, opts: { mode: 'strip' }) => string;
    };
    return mod.stripTypeScriptTypes(source, { mode: 'strip' });
  }
}

function shimImportMetaGlob(source: string): string {
  if (!source.includes('import.meta.glob')) return source;
  return `const __svelteTlaGlob = () => ({});\n${source.replace(/import\.meta\.glob(?:Eager)?\b/g, '__svelteTlaGlob')}`;
}

function walkPackages(dir: string, packages: Map<string, string>): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.isDirectory()) walkPackages(join(dir, entry.name), packages);
  }
  const pkgPath = join(dir, 'package.json');
  if (!isFile(pkgPath)) return;
  const json = readJson(pkgPath) as PackageJson | undefined;
  if (!json || typeof json.name !== 'string' || json.name.length === 0) return;
  const previous = packages.get(json.name);
  if (!previous || packageScore(dir) >= packageScore(previous)) packages.set(json.name, dir);
}

function packageScore(root: string): number {
  if (isDirectory(join(root, 'src/lib'))) return 3;
  if (isDirectory(join(root, 'src'))) return 2;
  return 1;
}

export type CompilerOptions = {
  reactivityProbeHref?: string;
  svelteClientHref?: string;
};

function liftProjectRoot(checkout: string): string {
  let current = resolve(checkout);
  const original = current;
  while (true) {
    if (
      isFile(join(current, 'svelte.config.js')) ||
      isFile(join(current, 'svelte.config.ts')) ||
      isFile(join(current, 'svelte.config.mjs')) ||
      (isFile(join(current, 'package.json')) && isDirectory(join(current, 'src/lib')))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) return original;
    current = parent;
  }
}

const compilerCache = new Map<string, CompileRepo>();

export function createCompiler(checkout: string, options: CompilerOptions = {}): CompileRepo {
  checkout = liftProjectRoot(checkout);
  const cacheKey = `${checkout}\0${options.reactivityProbeHref ?? ''}\0${options.svelteClientHref ?? ''}`;
  const cached = compilerCache.get(cacheKey);
  if (cached) return cached;
  const dir = join(
    tmpdir(),
    'svelte-tla-eval',
    hash(checkout + (options.reactivityProbeHref ?? '') + (options.svelteClientHref ?? ''))
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const emitted = new Map<string, string>();
  const require = createRequire(join(repoRoot(), 'package.json'));
  const appRequire = existsSync(join(checkout, 'package.json'))
    ? createRequire(join(checkout, 'package.json'))
    : undefined;
  const packages = new Map<string, string>();
  walkPackages(checkout, packages);
  const aliasCache = new Map<string, AliasRule[]>();
  const proxyHrefs = new Set<string>();

  function toolHref(specifier: string): string | undefined {
    try {
      return pathToFileURL(require.resolve(specifier)).href;
    } catch {
      try {
        return import.meta.resolve(specifier);
      } catch {
        return undefined;
      }
    }
  }

  function pinnedRuntime(specifier: string): boolean {
    return (
      specifier === 'svelte' ||
      specifier.startsWith('svelte/') ||
      specifier === '@sveltejs/kit' ||
      specifier.startsWith('@sveltejs/kit/')
    );
  }

  function stubbedAppPackage(specifier: string): boolean {
    if (specifier === 'cn' || specifier.endsWith('.css')) return true;
    if (specifier.includes('$types') || specifier.startsWith('@atproto/')) return true;
    if (specifier.startsWith('$app/') || specifier.startsWith('$env/')) return true;
    const names = [
      '@lucide/svelte',
      'lucide-svelte',
      'phosphor-svelte',
      'clsx',
      'tailwind-merge',
      'tailwind-variants',
      'svelte-sonner',
      'mode-watcher',
      'embla-carousel-svelte',
      'bits-ui',
      'shiki',
      'svelte-toolbelt',
      '@svecodocs/kit',
      'esm-env',
      'runed',
      'three',
      '@floating-ui/dom',
      '@floating-ui/core',
      'tabbable',
      '@internationalized/date',
      'dequal',
      'lz-string',
      'zod',
      '@codemirror',
      'codemirror',
      '@lezer',
      'codemirror-lang-hcl',
      'codemirror-lang-elixir'
    ];
    return names.some((name) => specifier === name || specifier.startsWith(name + '/'));
  }

  function installedPath(specifier: string, fromFile = checkout): string | undefined {
    if (stubbedAppPackage(specifier)) return undefined;
    try {
      const fromTool = require.resolve(specifier);
      if (isFile(fromTool)) return fromTool;
    } catch {
      try {
        const href = import.meta.resolve(specifier);
        if (href.startsWith('file:')) {
          const resolved = fileURLToPath(href);
          if (isFile(resolved)) return resolved;
        }
      } catch {
      }
    }
    if (pinnedRuntime(specifier)) return undefined;
    const roots = [dirname(fromFile), checkout];
    for (const root of roots) {
      try {
        const resolved = Bun.resolveSync(specifier, root);
        if (resolved.endsWith('.svelte') || resolved.includes('.svelte.')) return undefined;
        if (isFile(resolved)) return resolved;
      } catch {
      }
    }
    if (!appRequire) return undefined;
    try {
      const resolved = appRequire.resolve(specifier);
      if (resolved.endsWith('.svelte') || resolved.includes('.svelte.')) return undefined;
      if (!isFile(resolved)) return undefined;
      return resolved;
    } catch {
      return undefined;
    }
  }

  function installedNeedsEmit(absPath: string): boolean {
    if (absPath.endsWith('.ts') || absPath.endsWith('.mts') || absPath.endsWith('.cts')) return true;
    if (!absPath.endsWith('.js') && !absPath.endsWith('.mjs')) return false;
    try {
      return /['"]\$(?:app|env|lib)\//.test(readFileSync(absPath, 'utf8'));
    } catch {
      return false;
    }
  }

  function installedHref(specifier: string, fromFile = checkout): string | undefined {
    const resolved = installedPath(specifier, fromFile);
    if (!resolved || installedNeedsEmit(resolved)) return undefined;
    return pathToFileURL(resolved).href;
  }

  function writeOut(name: string, source: string): string {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
    return pathToFileURL(file).href;
  }

  function emitVirtual(name: string, source: string, kind: 'svelte' | 'module' | 'js'): string {
    const key = `virtual:${name}`;
    const cached = emitted.get(key);
    if (cached) return cached;
    let compiled = source;
    if (kind === 'svelte') compiled = compile(source, { generate: 'client', filename: name, dev: false }).js.code;
    if (kind === 'module') {
      compiled = compileModule(source, { filename: name, generate: 'client', dev: false }).js.code;
    }
    const href = writeOut(name.replace(/\.svelte(\.js)?$/, '.js'), rewrite(join(dir, name), compiled));
    emitted.set(key, href);
    return href;
  }

  function stubHref(specifier: string, statement: string): string {
    if (specifier.startsWith('@lucide/svelte/icons/') || specifier.startsWith('phosphor-svelte/')) {
      return emitVirtual('icon.svelte', ICON_SVELTE, 'svelte');
    }
    if (specifier === '@lucide/svelte' || specifier.startsWith('@lucide/svelte/')) {
      const icon = emitVirtual('icon.svelte', ICON_SVELTE, 'svelte');
      const names = importNames(statement);
      const href = writeOut(
        `lucide-${hash(specifier + ':' + names.join(','))}.js`,
        namedStubModule(icon, names.length > 0 ? names : ['ChevronRight', 'Search', 'X'])
      );
      proxyHrefs.add(href);
      return href;
    }
    if (specifier === 'phosphor-svelte' || specifier.startsWith('phosphor-svelte/')) {
      const icon = emitVirtual('icon.svelte', ICON_SVELTE, 'svelte');
      const names = importNames(statement);
      const href = writeOut(
        `phosphor-${hash(specifier + ':' + names.join(','))}.js`,
        namedStubModule(icon, names)
      );
      proxyHrefs.add(href);
      return href;
    }
    if (specifier === 'clsx' || specifier.startsWith('clsx/') || specifier === 'cn') {
      return writeOut('clsx.js', `${CLSX}\nexport { clsx as cn };\n`);
    }
    if (specifier === 'tailwind-merge') return writeOut('twmerge.js', TWMERGE);
    if (specifier === 'tailwind-variants') return writeOut('tv.js', TV);
    if (specifier === 'svelte-sonner') return writeOut('sonner.js', SONNER);
    if (specifier === 'mode-watcher') return writeOut('mode.js', MODE);
    if (specifier === 'embla-carousel-svelte') return writeOut('embla.js', EMBLA);
    if (specifier === 'bits-ui' || specifier.startsWith('bits-ui/')) {
      const empty = emitVirtual('empty.svelte', EMPTY_SVELTE, 'svelte');
      return writeOut('bits.js', bitsModule(empty));
    }
    if (specifier === '$app/paths') return writeOut('app-paths.js', PATHS);
    if (specifier === '$app/navigation') return writeOut('app-navigation.js', APP_NAVIGATION);
    if (specifier === '$app/env' || specifier === '$app/environment') return writeOut('app-env.js', APP_ENV);
    if (specifier === '$app/state' || specifier === '$app/stores') return writeOut('app-state.js', APP_STATE);
    if (specifier === '$app/server') return writeOut('app-server.js', APP_SERVER);
    if (specifier.startsWith('$app/')) return writeOut('app-state.js', APP_STATE);
    if (specifier.includes('$types') || specifier.startsWith('@atproto/')) return writeOut('empty.js', 'export default {};\n');
    if (specifier === 'shiki' || specifier.startsWith('shiki/')) {
      return writeOut(
        'shiki.js',
        `export async function codeToTokens(code) {
  return { tokens: [[{ content: code, htmlStyle: undefined }]] };
}
`
      );
    }
    if (specifier === 'svelte-toolbelt' || specifier.startsWith('svelte-toolbelt/')) {
      return emitVirtual('toolbelt.svelte.js', TOOLBELT, 'module');
    }
    if (specifier === '@svecodocs/kit' || specifier.startsWith('@svecodocs/kit/')) {
      const empty = emitVirtual('empty.svelte', EMPTY_SVELTE, 'svelte');
      return writeOut('svecodocs.js', svecodocsModule(empty));
    }
    if (specifier === 'esm-env' || specifier.startsWith('esm-env/')) return writeOut('esm-env.js', ESM_ENV);
    if (specifier === 'runed' || specifier.startsWith('runed/')) {
      const names = importNames(statement);
      return emitVirtual(`runed-${hash(names.join(','))}.svelte.js`, runedStubModule(names), 'module');
    }
    if (specifier === 'three' || specifier.startsWith('three/')) {
      const empty = emitVirtual('empty.svelte', EMPTY_SVELTE, 'svelte');
      const names = importNames(statement);
      const href = writeOut(`three-${hash(specifier + ':' + names.join(','))}.js`, threeStubModule(empty, names));
      proxyHrefs.add(href);
      return href;
    }
    if (specifier === '@floating-ui/dom' || specifier === '@floating-ui/core') return writeOut('floating.js', FLOATING);
    if (specifier === 'tabbable') return writeOut('tabbable.js', TABBABLE);
    if (specifier === '@internationalized/date') return writeOut('dates.js', DATES);
    if (specifier === 'dequal' || specifier.startsWith('dequal/')) return writeOut('dequal.js', DEQUAL);
    if (specifier === 'lz-string') return writeOut('lz-string.js', LZ_STRING);
    if (specifier === 'zod' || specifier.startsWith('zod/')) {
      return writeOut(
        'zod.js',
        `function chain() {
  const api = new Proxy({
    optional() { return chain(); },
    nullable() { return chain(); },
    nullish() { return chain(); },
    array() { return chain(); },
    default() { return chain(); },
    transform() { return chain(); },
    refine() { return chain(); },
    pipe() { return chain(); },
    describe() { return chain(); },
    catch() { return chain(); },
    regex() { return chain(); },
    min() { return chain(); },
    max() { return chain(); },
    length() { return chain(); },
    email() { return chain(); },
    url() { return chain(); },
    uuid() { return chain(); },
    nonempty() { return chain(); },
    positive() { return chain(); },
    negative() { return chain(); },
    int() { return chain(); },
    finite() { return chain(); },
    parse(v) { return v; },
    safeParse(v) { return { success: true, data: v }; },
    parseAsync(v) { return Promise.resolve(v); }
  }, {
    get(target, prop, recv) {
      if (prop in target) return Reflect.get(target, prop, recv);
      if (typeof prop === 'string') return (..._args) => chain();
      return undefined;
    }
  });
  return api;
}
export const z = {
  string: () => chain(),
  number: () => chain(),
  boolean: () => chain(),
  object: () => chain(),
  array: () => chain(),
  enum: () => chain(),
  literal: () => chain(),
  union: () => chain(),
  record: () => chain(),
  any: () => chain(),
  unknown: () => chain(),
  void: () => chain(),
  date: () => chain(),
  coerce: { string: () => chain(), number: () => chain(), boolean: () => chain() }
};
export default z;
`
      );
    }
    if (specifier.endsWith('.css')) return writeOut('empty-css.js', 'export default {};\n');
    const empty = emitVirtual('empty.svelte', EMPTY_SVELTE, 'svelte');
    const names = importNames(statement);
    const href = writeOut(`stub-${hash(specifier + ':' + names.join(','))}.js`, namedStubModule(empty, names));
    proxyHrefs.add(href);
    return href;
  }

  function rewriteProxyImport(statement: string, href: string): string | undefined {
    const trimmed = statement.trim();
    if (trimmed.startsWith('export')) return undefined;
    const local = `__stub_${hash(href)}`;
    const namespace = /import\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from/.exec(statement);
    if (namespace?.[1]) return `import ${namespace[1]} from '${href}';`;
    if (/^import\s+['"]/.test(trimmed) || /^import\s*\(/.test(trimmed)) return undefined;
    const lines = [`import ${local} from '${href}';`];
    const defaultMatch = /^import\s+([A-Za-z_$][\w$]*)\s*(?:,|\s+from)/.exec(trimmed);
    if (defaultMatch?.[1] && defaultMatch[1] !== 'type') {
      lines.push(`const ${defaultMatch[1]} = ${local};`);
    }
    const named = /\{([^}]+)\}/.exec(statement);
    if (named?.[1]) {
      for (const part of named[1].split(',')) {
        const cleaned = part.replace(/^\s*type\s+/, '').trim();
        if (!cleaned) continue;
        const bits = cleaned.split(/\s+as\s+/);
        const imported = (bits[0] ?? '').trim();
        const binding = (bits[1] ?? bits[0] ?? '').trim();
        if (!imported || !binding || !/^[A-Za-z_$][\w$]*$/.test(binding)) continue;
        lines.push(`const ${binding} = ${local}[${JSON.stringify(imported)}];`);
      }
    }
    return lines.length > 1 ? lines.join('\n') : undefined;
  }

  function findLibDir(fromFile: string): string | undefined {
    let current = dirname(fromFile);
    while (true) {
      const nested = join(current, 'src/lib');
      if (isDirectory(nested)) return nested;
      if (current.endsWith('/src') && isDirectory(join(current, 'lib'))) return join(current, 'lib');
      if (current === checkout) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    const fallback = join(checkout, 'src/lib');
    return isDirectory(fallback) ? fallback : undefined;
  }

  function nearestFile(fromFile: string, names: string[]): string | undefined {
    let current = dirname(fromFile);
    while (true) {
      for (const name of names) {
        const candidate = join(current, name);
        if (isFile(candidate)) return candidate;
      }
      if (current === checkout) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    for (const name of names) {
      const candidate = join(checkout, name);
      if (isFile(candidate)) return candidate;
    }
    return undefined;
  }

  function nearestPackage(fromFile: string): { root: string; json: PackageJson } | undefined {
    let current = dirname(fromFile);
    while (true) {
      const pkgPath = join(current, 'package.json');
      if (isFile(pkgPath)) {
        const json = readJson(pkgPath) as PackageJson | undefined;
        if (json) return { root: current, json };
      }
      if (current === checkout) break;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return undefined;
  }

  function aliasRules(fromFile: string): AliasRule[] {
    const cacheKey = dirname(fromFile);
    const cached = aliasCache.get(cacheKey);
    if (cached) return cached;
    const rules: AliasRule[] = [];
    const svelteConfig = nearestFile(fromFile, ['svelte.config.js', 'svelte.config.ts', 'svelte.config.mjs']);
    if (svelteConfig) {
      const source = readFileSync(svelteConfig, 'utf8');
      const aliasBlock = /alias\s*:\s*\{([\s\S]*?)\}/.exec(source);
      if (aliasBlock?.[1]) {
        for (const match of aliasBlock[1].matchAll(/['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]/g)) {
          const key = match[1];
          const target = match[2];
          if (!key || !target) continue;
          rules.push({
            key: key.replace(/\/\*$/, ''),
            target: join(dirname(svelteConfig), target.replace(/\/\*$/, '')),
            wildcard: key.endsWith('/*') || target.endsWith('/*')
          });
        }
      }
      rules.push({ key: '$lib', target: join(dirname(svelteConfig), 'src/lib'), wildcard: true });
    }
    const tsconfig = nearestFile(fromFile, ['tsconfig.json', 'jsconfig.json']);
    if (tsconfig) collectTsconfigAliases(tsconfig, rules, new Set());
    aliasCache.set(cacheKey, rules);
    return rules;
  }

  function collectTsconfigAliases(configPath: string, rules: AliasRule[], seen: Set<string>): void {
    if (seen.has(configPath) || !isFile(configPath)) return;
    seen.add(configPath);
    const json = readJson(configPath) as
      | { extends?: string; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } }
      | undefined;
    if (!json) return;
    if (typeof json.extends === 'string' && json.extends.startsWith('.')) {
      const extended = resolveFile(join(dirname(configPath), json.extends)) ?? join(dirname(configPath), json.extends);
      collectTsconfigAliases(extended.endsWith('.json') ? extended : extended + '.json', rules, seen);
    }
    const baseUrl = join(dirname(configPath), json.compilerOptions?.baseUrl ?? '.');
    const paths = json.compilerOptions?.paths ?? {};
    for (const [key, values] of Object.entries(paths)) {
      const target = values[0];
      if (!target) continue;
      rules.push({
        key: key.replace(/\/\*$/, ''),
        target: join(baseUrl, target.replace(/\/\*$/, '')),
        wildcard: key.endsWith('/*') || target.endsWith('/*')
      });
    }
  }

  function resolveAlias(fromFile: string, specifier: string): string | undefined {
    if (specifier.startsWith('$lib/') || specifier === '$lib' || specifier.startsWith('#lib/') || specifier === '#lib') {
      const pkg = nearestPackage(fromFile);
      const mapped = pkg ? resolvePackageImport(pkg.root, pkg.json, specifier) : undefined;
      if (mapped) return mapped;
    }
    for (const rule of aliasRules(fromFile)) {
      if (specifier === rule.key) return resolveFile(rule.target);
      if (rule.wildcard && specifier.startsWith(rule.key + '/')) {
        return resolveFile(join(rule.target, specifier.slice(rule.key.length + 1)));
      }
    }
    if (specifier.startsWith('$lib/') || specifier.startsWith('#lib/')) {
      const lib = findLibDir(fromFile);
      return lib ? resolveFile(join(lib, specifier.slice(5))) : undefined;
    }
    return undefined;
  }

  function resolvePackageImport(root: string, json: PackageJson, specifier: string): string | undefined {
    const imports = json.imports;
    if (!imports) return undefined;
    const exact = imports[specifier];
    const exactTarget = exportTarget(exact);
    if (exactTarget) return resolveExisting(root, exactTarget);
    for (const [key, value] of Object.entries(imports)) {
      if (!key.endsWith('/*') && !key.endsWith('*')) continue;
      const prefix = key.replace(/\*$/, '');
      if (!specifier.startsWith(prefix)) continue;
      const target = exportTarget(value);
      if (!target) continue;
      const rest = specifier.slice(prefix.length);
      return resolveExisting(root, target.replace(/\*$/, rest));
    }
    return undefined;
  }

  function resolveExisting(root: string, target: string): string | undefined {
    const cleaned = target.replace(/^\.\//, '');
    const direct = resolveFile(join(root, cleaned));
    if (direct) return direct;
    if (cleaned.startsWith('dist/')) {
      const rest = cleaned.slice('dist/'.length);
      return (
        resolveFile(join(root, 'src/lib', rest)) ??
        resolveFile(join(root, 'src', rest)) ??
        resolveFile(join(root, rest))
      );
    }
    return undefined;
  }

  function resolvePackageEntry(root: string, json: PackageJson, subpath: string): string | undefined {
    const exportsField = json.exports;
    if (!subpath) {
      const fromExports =
        typeof exportsField === 'string'
          ? exportsField
          : exportsField && typeof exportsField === 'object'
            ? exportTarget((exportsField as Record<string, unknown>)['.']) ?? exportTarget(exportsField)
            : undefined;
      const candidates = [fromExports, json.svelte, json.module, json.main, './src/lib/index.ts', './src/index.ts'];
      for (const candidate of candidates) {
        if (!candidate) continue;
        const found = resolveExisting(root, candidate);
        if (found) return found;
      }
      return resolveFile(join(root, 'src/lib/index')) ?? resolveFile(join(root, 'src/index'));
    }
    if (exportsField && typeof exportsField === 'object') {
      const record = exportsField as Record<string, unknown>;
      const exact = exportTarget(record['./' + subpath]);
      if (exact) {
        const found = resolveExisting(root, exact);
        if (found) return found;
      }
      for (const [key, value] of Object.entries(record)) {
        if (!key.includes('*')) continue;
        const [prefix, suffix] = key.split('*');
        if (!prefix || !('./' + subpath).startsWith(prefix)) continue;
        if (suffix && !('./' + subpath).endsWith(suffix)) continue;
        const star = ('./' + subpath).slice(prefix.length, suffix ? -suffix.length : undefined);
        const target = exportTarget(value);
        if (!target) continue;
        const found = resolveExisting(root, target.replace('*', star));
        if (found) return found;
      }
    }
    return (
      resolveFile(join(root, 'src/lib', subpath)) ??
      resolveFile(join(root, 'src', subpath)) ??
      resolveFile(join(root, subpath))
    );
  }

  function resolveWorkspace(specifier: string): string | undefined {
    const { name, subpath } = splitSpecifier(specifier);
    const root = packages.get(name);
    if (!root) return undefined;
    const json = (readJson(join(root, 'package.json')) as PackageJson | undefined) ?? {};
    return resolvePackageEntry(root, json, subpath);
  }

  function emitAssetModule(absPath: string | undefined, query: string, label: string): string {
    if (hasQueryFlag(query, 'sharedworker')) {
      return writeOut(
        `asset-sharedworker-${hash(label)}.js`,
        `export default class {
  constructor() {
    this.port = {
      start() {},
      close() {},
      postMessage() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return false; }
    };
  }
  addEventListener() {}
  removeEventListener() {}
}
`
      );
    }
    if (hasQueryFlag(query, 'worker')) {
      return writeOut(
        `asset-worker-${hash(label)}.js`,
        `export default class {
  constructor() {}
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return false; }
}
`
      );
    }
    if (hasQueryFlag(query, 'raw')) {
      const source = absPath && isFile(absPath) ? readFileSync(absPath, 'utf8') : '';
      return writeOut(`asset-raw-${hash(label)}.js`, `export default ${JSON.stringify(source)};\n`);
    }
    return writeOut(`asset-url-${hash(label)}.js`, `export default ${JSON.stringify('data:,')};\n`);
  }

  function parseViteDefines(): Map<string, string> {
    const defines = new Map<string, string>();
    for (const name of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts']) {
      const path = join(checkout, name);
      if (!isFile(path)) continue;
      const source = readFileSync(path, 'utf8');
      const block = /define\s*:\s*\{([\s\S]*?)\n\s*\}/.exec(source) ?? /define\s*:\s*\{([\s\S]*?)\}/.exec(source);
      if (!block?.[1]) continue;
      const defineBlock = stripDefineComments(block[1]);
      for (const match of defineBlock.matchAll(/(['"]?)([A-Za-z_$][\w.$]*)\1\s*:\s*([^,\n]+)/g)) {
        const key = match[2];
        if (!key) continue;
        let value = match[3]?.trim() ?? '';
        if (!value) continue;
        const stringified = /^JSON\.stringify\s*\((.*)\)\s*$/.exec(value);
        if (stringified?.[1]) {
          const inner = stringified[1].trim();
          const quoted = /^(['"])(.*)\1$/.exec(inner);
          if (quoted) {
            value = JSON.stringify(quoted[2] ?? '');
          } else {
            value = '""';
          }
        } else if (/^(['"]).*\1$/.test(value) || value === 'true' || value === 'false' || value === 'null' || /^-?\d+(\.\d+)?$/.test(value)) {
          if (/^'/.test(value) && /'$/.test(value)) value = JSON.stringify(value.slice(1, -1));
        } else {
          value = 'undefined';
        }
        defines.set(key, value);
      }
    }
    return defines;
  }

  function stripDefineComments(source: string): string {
    let out = '';
    let i = 0;
    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];
      if (ch === '"' || ch === "'" || ch === '`') {
        const quote = ch;
        out += ch;
        i += 1;
        while (i < source.length) {
          out += source[i];
          if (source[i] === '\\') {
            i += 1;
            if (i < source.length) out += source[i];
            i += 1;
            continue;
          }
          if (source[i] === quote) {
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (ch === '/' && next === '/') {
        i += 2;
        while (i < source.length && source[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
        i += 2;
        continue;
      }
      out += ch;
      i += 1;
    }
    return out;
  }

  const viteDefines = parseViteDefines();

  function replaceFreeIdent(source: string, key: string, value: string): string {
    type Ast = {
      type: string;
      start: number;
      end: number;
      name?: string;
      kind?: string;
      computed?: boolean;
      shorthand?: boolean;
      [k: string]: unknown;
    };
    let ast: Ast;
    try {
      ast = parse(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        allowAwaitOutsideFunction: true,
        allowReturnOutsideFunction: true
      }) as unknown as Ast;
    } catch {
      return source;
    }
    const skipParent = (parent: Ast | undefined, parentKey: string | undefined): boolean => {
      if (!parent || !parentKey) return false;
      if (parent.type === 'MemberExpression' && parentKey === 'property' && parent.computed !== true) return true;
      if (
        (parent.type === 'Property' || parent.type === 'PropertyDefinition' || parent.type === 'MethodDefinition') &&
        parentKey === 'key' &&
        parent.computed !== true &&
        parent.shorthand !== true
      ) {
        return true;
      }
      if (
        parent.type === 'ImportSpecifier' ||
        parent.type === 'ExportSpecifier' ||
        parent.type === 'ImportDefaultSpecifier' ||
        parent.type === 'ImportNamespaceSpecifier'
      ) {
        return true;
      }
      if (
        (parent.type === 'FunctionDeclaration' ||
          parent.type === 'FunctionExpression' ||
          parent.type === 'ClassDeclaration' ||
          parent.type === 'ClassExpression') &&
        parentKey === 'id'
      ) {
        return true;
      }
      if (parent.type === 'VariableDeclarator' && parentKey === 'id') return true;
      if (parent.type === 'LabeledStatement' && parentKey === 'label') return true;
      if ((parent.type === 'BreakStatement' || parent.type === 'ContinueStatement') && parentKey === 'label') return true;
      if (parent.type === 'CatchClause' && parentKey === 'param') return true;
      return false;
    };
    const staticMemberKey = (node: Ast): string | undefined => {
      if (node.type !== 'MemberExpression' || node.computed === true || node.optional === true) return undefined;
      const parts: string[] = [];
      let current: Ast | undefined = node;
      while (current && current.type === 'MemberExpression') {
        if (current.computed === true || current.optional === true) return undefined;
        const property = current.property as Ast | undefined;
        if (!property || property.type !== 'Identifier' || typeof property.name !== 'string') return undefined;
        parts.push(property.name);
        current = current.object as Ast | undefined;
      }
      if (!current || current.type !== 'Identifier' || typeof current.name !== 'string') return undefined;
      parts.push(current.name);
      return parts.reverse().join('.');
    };
    const patternNames = (node: Ast | undefined, into: Set<string>) => {
      if (!node) return;
      if (node.type === 'Identifier' && typeof node.name === 'string') into.add(node.name);
      else if (node.type === 'RestElement') patternNames(node.argument as Ast | undefined, into);
      else if (node.type === 'AssignmentPattern') patternNames(node.left as Ast | undefined, into);
      else if (node.type === 'ArrayPattern') {
        for (const item of (node.elements as Array<Ast | null> | undefined) ?? []) patternNames(item ?? undefined, into);
      } else if (node.type === 'ObjectPattern') {
        for (const prop of (node.properties as Ast[] | undefined) ?? []) {
          if (prop.type === 'RestElement') patternNames(prop, into);
          else patternNames(prop.value as Ast | undefined, into);
        }
      }
    };
    const walkVars = (node: unknown, into: Set<string>) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) walkVars(item, into);
        return;
      }
      const current = node as Ast;
      if (typeof current.type !== 'string') return;
      if (
        current.type === 'FunctionDeclaration' ||
        current.type === 'FunctionExpression' ||
        current.type === 'ArrowFunctionExpression' ||
        current.type === 'ClassDeclaration' ||
        current.type === 'ClassExpression'
      ) {
        return;
      }
      if (current.type === 'VariableDeclaration' && current.kind === 'var') {
        for (const decl of (current.declarations as Ast[] | undefined) ?? []) patternNames(decl.id as Ast | undefined, into);
      }
      for (const [childKey, child] of Object.entries(current)) {
        if (childKey === 'type' || childKey === 'start' || childKey === 'end' || childKey === 'loc' || childKey === 'range') continue;
        walkVars(child, into);
      }
    };
    const collectLexical = (stmt: Ast | undefined, into: Set<string>) => {
      if (!stmt) return;
      if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
        for (const decl of (stmt.declarations as Ast[] | undefined) ?? []) patternNames(decl.id as Ast | undefined, into);
      } else if ((stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') && stmt.id) {
        patternNames(stmt.id as Ast, into);
      } else if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') {
        collectLexical(stmt.declaration as Ast | undefined, into);
      }
    };
    const scopeNames = (node: Ast): Set<string> | undefined => {
      const names = new Set<string>();
      if (node.type === 'Program') {
        for (const stmt of (node.body as Ast[] | undefined) ?? []) {
          if (stmt.type === 'ImportDeclaration') {
            for (const spec of (stmt.specifiers as Ast[] | undefined) ?? []) patternNames(spec.local as Ast | undefined, names);
          }
          collectLexical(stmt, names);
        }
        walkVars(node, names);
        return names;
      }
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
        if (node.type === 'FunctionExpression') patternNames(node.id as Ast | undefined, names);
        for (const param of (node.params as Ast[] | undefined) ?? []) patternNames(param, names);
        return names;
      }
      if (node.type === 'BlockStatement' || node.type === 'StaticBlock') {
        for (const stmt of (node.body as Ast[] | undefined) ?? []) collectLexical(stmt, names);
        return names;
      }
      if (node.type === 'SwitchStatement') {
        for (const branch of (node.cases as Ast[] | undefined) ?? []) {
          for (const stmt of (branch.consequent as Ast[] | undefined) ?? []) collectLexical(stmt, names);
        }
        return names;
      }
      if (node.type === 'ClassExpression') {
        patternNames(node.id as Ast | undefined, names);
        return names;
      }
      if (node.type === 'CatchClause') {
        patternNames(node.param as Ast | undefined, names);
        return names;
      }
      if (node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
        const init = (node.init ?? node.left) as Ast | undefined;
        if (init?.type === 'VariableDeclaration' && init.kind !== 'var') {
          for (const decl of (init.declarations as Ast[] | undefined) ?? []) patternNames(decl.id as Ast | undefined, names);
        }
        return names;
      }
      return undefined;
    };
    const writeForChild = (parent: Ast, childKey: string, writing: boolean): boolean => {
      if (parent.type === 'AssignmentExpression') return childKey === 'left';
      if (parent.type === 'UpdateExpression') return childKey === 'argument';
      if (parent.type === 'ForInStatement' || parent.type === 'ForOfStatement') return childKey === 'left';
      if (!writing) return false;
      if (parent.type === 'MemberExpression') return false;
      if (parent.type === 'AssignmentPattern') return childKey === 'left';
      if (parent.type === 'RestElement') return childKey === 'argument';
      if (parent.type === 'ArrayPattern') return childKey === 'elements';
      if (parent.type === 'ObjectPattern') return childKey === 'properties';
      if (parent.type === 'Property') return parent.shorthand === true ? writing : childKey === 'value';
      return writing;
    };
    const bound = (name: string, scopes: Set<string>[]): boolean => scopes.some((scope) => scope.has(name));
    const rootName = (node: Ast): string | undefined => {
      let current: Ast | undefined = node;
      while (current && current.type === 'MemberExpression') current = current.object as Ast | undefined;
      return current?.type === 'Identifier' ? current.name : undefined;
    };
    const edits = new Map<number, { end: number; text: string }>();
    const dotted = key.includes('.');
    const visit = (node: unknown, parent: Ast | undefined, parentKey: string | undefined, scopes: Set<string>[], write: boolean) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item, parent, parentKey, scopes, write);
        return;
      }
      const current = node as Ast;
      if (typeof current.type !== 'string') return;
      const names = current.type === 'SwitchStatement' ? undefined : scopeNames(current);
      if (names) scopes.push(names);
      const bodyVars =
        parent &&
        parentKey === 'body' &&
        (parent.type === 'FunctionDeclaration' || parent.type === 'FunctionExpression' || parent.type === 'ArrowFunctionExpression')
          ? (() => {
              const vars = new Set<string>();
              walkVars(current, vars);
              return vars;
            })()
          : undefined;
      if (bodyVars) scopes.push(bodyVars);
      if (!write && dotted) {
        if (staticMemberKey(current) === key) {
          const root = rootName(current);
          if (!root || !bound(root, scopes)) edits.set(current.start, { end: current.end, text: value });
        }
      } else if (
        !write &&
        current.type === 'Identifier' &&
        current.name === key &&
        !skipParent(parent, parentKey) &&
        !bound(key, scopes)
      ) {
        const shorthand = parent?.type === 'Property' && parent.shorthand === true;
        edits.set(current.start, { end: current.end, text: shorthand ? `${key}: ${value}` : value });
      }
      for (const [childKey, child] of Object.entries(current)) {
        if (childKey === 'type' || childKey === 'start' || childKey === 'end' || childKey === 'loc' || childKey === 'range') {
          continue;
        }
        if (current.type === 'SwitchStatement' && childKey === 'cases') {
          const switchNames = scopeNames(current);
          if (switchNames) scopes.push(switchNames);
          visit(child, current, childKey, scopes, writeForChild(current, childKey, write));
          if (switchNames) scopes.pop();
          continue;
        }
        visit(child, current, childKey, scopes, writeForChild(current, childKey, write));
      }
      if (bodyVars) scopes.pop();
      if (names) scopes.pop();
    };
    visit(ast, undefined, undefined, [], false);
    const starts = [...edits.keys()].sort((a, b) => b - a);
    let out = source;
    let limit = source.length;
    for (const start of starts) {
      const edit = edits.get(start);
      if (!edit || edit.end > limit) continue;
      out = `${out.slice(0, start)}${edit.text}${out.slice(edit.end)}`;
      limit = start;
    }
    return out;
  }

  function applyDefines(source: string): string {
    let out = source;
    const applied = new Set<string>();
    const keys = [...viteDefines.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [key, value] of keys) {
      out = replaceFreeIdent(out, key, value);
      applied.add(key);
    }
    for (const match of out.matchAll(/\bAPP_[A-Z0-9_]+\b/g)) {
      const key = match[0];
      if (!key || applied.has(key)) continue;
      const before = out[match.index! - 1];
      if (before === '.') continue;
      out = replaceFreeIdent(out, key, '""');
      applied.add(key);
    }
    return out;
  }

  function resolveSvelteHref(specifier: string, generate: CompileGenerate): string | undefined {
    if (generate === 'server') {
      if (specifier === 'svelte') return pathToFileURL(resolvePackageFile('svelte', 'src', 'index-server.js')).href;
      if (specifier === 'svelte/internal') return pathToFileURL(resolvePackageFile('svelte', 'src', 'internal', 'index.js')).href;
      if (specifier === 'svelte/internal/server') {
        return pathToFileURL(resolvePackageFile('svelte', 'src', 'internal', 'server', 'index.js')).href;
      }
      if (specifier === 'svelte/legacy') return pathToFileURL(resolvePackageFile('svelte', 'src', 'legacy', 'legacy-server.js')).href;
      if (specifier.startsWith('svelte/')) return installedHref(specifier);
      return pathToFileURL(resolvePackageFile('svelte', 'src', 'index-server.js')).href;
    }
    if (specifier === 'svelte' && options.svelteClientHref) return options.svelteClientHref;
    return installedHref(specifier);
  }

  function resolveSpecifier(fromFile: string, specifier: string, generate: CompileGenerate, statement: string): string {
    if (specifier.startsWith('node:')) return specifier;
    if (specifier === 'svelte/reactivity' && options.reactivityProbeHref) {
      return options.reactivityProbeHref;
    }
    if (specifier === 'svelte' || specifier.startsWith('svelte/')) {
      const href = resolveSvelteHref(specifier, generate);
      return href ?? stubHref(specifier, statement);
    }
    if (specifier.includes('$types')) return stubHref(specifier, statement);
    const { bare, query } = splitAssetQuery(specifier);
    const isAsset =
      hasQueryFlag(query, 'url') ||
      hasQueryFlag(query, 'raw') ||
      hasQueryFlag(query, 'worker') ||
      hasQueryFlag(query, 'sharedworker');
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const base = bare.startsWith('/') ? bare : join(dirname(fromFile), bare);
      const found = resolveFile(base);
      if (isAsset) return emitAssetModule(found, query, `${fromFile}:${specifier}`);
      if (bare.endsWith('.css') || found?.endsWith('.css')) return stubHref(bare, statement);
      if (!found) throw new Error(`missing relative import ${specifier} from ${fromFile}`);
      return emit(found, generate);
    }
    if (isAsset) {
      const aliased = resolveAlias(fromFile, bare);
      if (aliased) return emitAssetModule(aliased, query, `${fromFile}:${specifier}`);
      const workspace = resolveWorkspace(bare);
      if (workspace) return emitAssetModule(workspace, query, `${fromFile}:${specifier}`);
      return emitAssetModule(undefined, query, `${fromFile}:${specifier}`);
    }
    const aliased = resolveAlias(fromFile, specifier);
    if (aliased) return emit(aliased, generate);
    if (specifier.startsWith('$lib/') || specifier.startsWith('#lib/') || specifier === '$lib' || specifier === '#lib') {
      throw new Error(`missing $lib import ${specifier} from ${fromFile}`);
    }
    const workspace = resolveWorkspace(specifier);
    if (workspace) return emit(workspace, generate);
    if (specifier.startsWith('$app/') || specifier.startsWith('$env/') || stubbedAppPackage(specifier)) {
      return stubHref(specifier, statement);
    }
    const installed = installedPath(specifier, fromFile);
    if (installed) return installedNeedsEmit(installed) ? emit(installed, generate) : pathToFileURL(installed).href;
    return stubHref(specifier, statement);
  }

  function rewrite(fromFile: string, source: string, generate: CompileGenerate = 'client'): string {
    return source.replace(importRe(), (full, a, b) => {
      const spec = a ?? b;
      if (!spec || spec.startsWith('file:') || spec.startsWith('/')) return full;
      const next = resolveSpecifier(fromFile, spec, generate, full);
      if (proxyHrefs.has(next)) {
        const rewritten = rewriteProxyImport(full, next);
        if (rewritten) return rewritten;
      }
      return full.replace(`'${spec}'`, `'${next}'`).replace(`"${spec}"`, `"${next}"`);
    });
  }

  function emit(absPath: string, generate: CompileGenerate = 'client'): string {
    const cacheKey = `${generate}:${absPath}`;
    const cached = emitted.get(cacheKey);
    if (cached) return cached;
    const source = readFileSync(absPath, 'utf8');
    const outName = `${generate}-${hash(absPath)}-${relative(checkout, absPath).replace(/[^a-zA-Z0-9._-]+/g, '_')}.js`;
    const href = pathToFileURL(join(dir, outName)).href;
    emitted.set(cacheKey, href);
    try {
      if (absPath.endsWith('.json')) {
        writeFileSync(join(dir, outName), `export default ${source};\n`);
        return href;
      }
      let js = source;
      if (absPath.endsWith('.svelte')) {
        js = compile(source, { generate, filename: absPath, dev: false }).js.code;
      } else if (absPath.endsWith('.svelte.ts') || absPath.endsWith('.svelte.js')) {
        const stripped = absPath.endsWith('.svelte.ts') ? stripTs(source) : source;
        js = compileModule(stripped, {
          filename: absPath.replace(/\.ts$/, '.js'),
          generate,
          dev: false
        }).js.code;
      } else if (absPath.endsWith('.ts') || absPath.endsWith('.mts') || absPath.endsWith('.cts')) {
        js = stripTs(source);
      }
      const rewritten = applyDefines(shimImportMetaGlob(rewrite(absPath, js, generate)));
      writeFileSync(join(dir, outName), rewritten);
      return href;
    } catch (error) {
      emitted.delete(cacheKey);
      throw error;
    }
  }

  const compiler = { dir, emit, rewrite };
  compilerCache.set(cacheKey, compiler);
  return compiler;
}

export function compiledHref(checkout: string, file: string): string {
  const abs = file.startsWith('/') ? file : join(checkout, file);
  if (!existsSync(abs)) throw new Error(`missing file ${file}`);
  return createCompiler(checkout).emit(abs);
}
