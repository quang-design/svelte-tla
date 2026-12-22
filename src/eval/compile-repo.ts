import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { repoRoot } from '../models.ts';
import {
  APP_STATE,
  BITS,
  CLSX,
  EMBLA,
  EMPTY_SVELTE,
  ICON_SVELTE,
  MODE,
  PATHS,
  SONNER,
  TV,
  TWMERGE,
  lucideModule
} from './stubs.ts';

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

function resolveFile(base: string): string | undefined {
  const candidates = [base];
  if (base.endsWith('.js')) {
    candidates.push(base.slice(0, -3) + '.ts', base.slice(0, -3) + '.svelte');
  }
  candidates.push(base + '.ts', base + '.js', base + '.svelte', join(base, 'index.ts'), join(base, 'index.js'));
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return undefined;
}

function collectImports(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(importRe())) {
    const spec = match[1] ?? match[2];
    if (spec) found.add(spec);
  }
  return [...found];
}

export type CompileRepo = {
  dir: string;
  emit: (absPath: string) => string;
  rewrite: (fromFile: string, source: string) => string;
};

function stripTs(source: string): string {
  const bun = (globalThis as { Bun?: { Transpiler: new (opts: { loader: 'ts' }) => { transformSync: (input: string) => string } } }).Bun;
  if (bun) return new bun.Transpiler({ loader: 'ts' }).transformSync(source);
  const mod = createRequire(import.meta.url)('node:module') as {
    stripTypeScriptTypes: (input: string, opts: { mode: 'strip' }) => string;
  };
  return mod.stripTypeScriptTypes(source, { mode: 'strip' });
}

export function createCompiler(checkout: string): CompileRepo {
  const dir = join(tmpdir(), 'svelte-tla-eval', hash(checkout));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
  const emitted = new Map<string, string>();
  const require = createRequire(join(repoRoot(), 'package.json'));

  function installed(specifier: string): boolean {
    try {
      require.resolve(specifier);
      return true;
    } catch {
      return false;
    }
  }

  function writeOut(name: string, source: string): string {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
    return pathToFileURL(file).href;
  }

  function stubHref(specifier: string): string {
    if (specifier.startsWith('@lucide/svelte/icons/')) {
      return emitVirtual('icon.svelte', ICON_SVELTE, true);
    }
    if (specifier === '@lucide/svelte' || specifier.startsWith('@lucide/svelte/')) {
      const icon = emitVirtual('icon.svelte', ICON_SVELTE, true);
      return writeOut('lucide.js', lucideModule(icon));
    }
    if (specifier === 'clsx' || specifier.startsWith('clsx/')) return writeOut('clsx.js', CLSX);
    if (specifier === 'tailwind-merge') return writeOut('twmerge.js', TWMERGE);
    if (specifier === 'tailwind-variants') return writeOut('tv.js', TV);
    if (specifier === 'svelte-sonner') return writeOut('sonner.js', SONNER);
    if (specifier === 'mode-watcher') return writeOut('mode.js', MODE);
    if (specifier === 'embla-carousel-svelte') return writeOut('embla.js', EMBLA);
    if (specifier === 'bits-ui' || specifier.startsWith('bits-ui/')) {
      const empty = emitVirtual('empty.svelte', EMPTY_SVELTE, true);
      return writeOut(
        'bits.js',
        `import Empty from '${empty}';
function part() { return Empty; }
export const Dialog = { Root: Empty, Portal: Empty, Content: Empty, Overlay: Empty, Trigger: Empty, Close: Empty, Title: Empty, Description: Empty };
export const Avatar = { Root: Empty, Image: Empty, Fallback: Empty };
export const Separator = { Root: Empty };
export const Label = { Root: Empty };
export default { Dialog, Avatar };
`
      );
    }
    if (specifier === '$app/paths') return writeOut('app-paths.js', PATHS);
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
    return writeOut(`stub-${hash(specifier)}.js`, 'export default {};\nexport const cn = (...args) => args.filter(Boolean).join(" ");\n');
  }

  function emitVirtual(name: string, source: string, svelte: boolean): string {
    const key = `virtual:${name}`;
    const cached = emitted.get(key);
    if (cached) return cached;
    const compiled = svelte
      ? compile(source, { generate: 'client', filename: name, dev: false }).js.code
      : source;
    const href = writeOut(name.replace(/\.svelte$/, '.js'), rewrite(join(dir, name), compiled));
    emitted.set(key, href);
    return href;
  }

  function resolveSpecifier(fromFile: string, specifier: string): string {
    if (specifier.startsWith('node:')) return specifier;
    if (specifier === 'svelte' || specifier.startsWith('svelte/')) {
      try {
        return pathToFileURL(require.resolve(specifier)).href;
      } catch {
        return stubHref(specifier);
      }
    }
    if (specifier.startsWith('$lib/')) {
      const found = resolveFile(join(checkout, 'src/lib', specifier.slice(5)));
      if (!found) throw new Error(`missing $lib import ${specifier} from ${fromFile}`);
      return emit(found);
    }
    if (specifier.startsWith('.') || specifier.startsWith('/')) {
      const base = specifier.startsWith('/') ? specifier : join(dirname(fromFile), specifier);
      const found = resolveFile(base);
      if (!found) throw new Error(`missing relative import ${specifier} from ${fromFile}`);
      return emit(found);
    }
    if (installed(specifier)) return pathToFileURL(require.resolve(specifier)).href;
    return stubHref(specifier);
  }

  function rewrite(fromFile: string, source: string): string {
    return source.replace(importRe(), (full, a, b) => {
      const spec = a ?? b;
      if (!spec || spec.startsWith('file:') || spec.startsWith('/')) return full;
      const next = resolveSpecifier(fromFile, spec);
      return full.replace(`'${spec}'`, `'${next}'`).replace(`"${spec}"`, `"${next}"`);
    });
  }

  function emit(absPath: string): string {
    const cached = emitted.get(absPath);
    if (cached) return cached;
    const source = readFileSync(absPath, 'utf8');
    const outName = `${hash(absPath)}-${relative(checkout, absPath).replace(/[^a-zA-Z0-9._-]+/g, '_')}.js`;
    emitted.set(absPath, pathToFileURL(join(dir, outName)).href);
    let js = source;
    if (absPath.endsWith('.svelte')) {
      js = compile(source, { generate: 'client', filename: absPath, dev: false }).js.code;
    } else if (absPath.endsWith('.ts') || absPath.endsWith('.svelte.ts')) {
      js = stripTs(source);
    }
    const rewritten = rewrite(absPath, js);
    writeFileSync(join(dir, outName), rewritten);
    return pathToFileURL(join(dir, outName)).href;
  }

  return { dir, emit, rewrite };
}

export function compiledHref(checkout: string, file: string): string {
  const abs = file.startsWith('/') ? file : join(checkout, file);
  if (!existsSync(abs)) throw new Error(`missing file ${file}`);
  return createCompiler(checkout).emit(abs);
}
