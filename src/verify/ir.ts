import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse } from 'svelte/compiler';
import { childNodes, positionOf, walkAst, type AstNode, type ParsedFile } from './discover.ts';
import { containsAwait, literalInit, printExpr, printStmts, safeImportedInit, writesIn, type PrintCtx } from './print.ts';

export type Bounds = {
  maxGen: number;
  maxInflight: number;
  maxNav: number;
};

export const DEFAULT_BOUNDS: Bounds = { maxGen: 2, maxInflight: 2, maxNav: 2 };

function writeBounds(bounds: Bounds): Bounds {
  return {
    ...bounds,
    maxGen: Math.max(bounds.maxGen, bounds.maxInflight + bounds.maxNav + 2)
  };
}

function navBounds(bounds: Bounds): Bounds {
  return writeBounds(bounds);
}

export type ComponentIr = {
  id: string;
  file: string;
  line: number;
  mounted: string;
};

export type CellKind = 'state' | 'store' | 'context' | 'local' | 'module';

export type CellWriter = {
  file: string;
  line: number;
  kind: 'async' | 'edit' | 'sync';
  name?: string;
};

export type CellIr = {
  id: string;
  kind: CellKind;
  file: string;
  name: string;
  init: string;
  writers: CellWriter[];
};

export type LifecycleSiteKind = 'attach' | 'effect' | 'onmount';

export type ModelCell = {
  name: string;
  init: string;
};

export type ActionIr = {
  name: string;
  body: string[];
  reinit: ModelCell[];
  cancelInflight: boolean;
};

export type LifecycleAsyncFlow = {
  kind: 'lifecycle-async';
  id: string;
  component: string;
  file: string;
  line: number;
  site: LifecycleSiteKind;
  cells: ModelCell[];
  start: ActionIr;
  cleanup: ActionIr;
  resolve: ActionIr;
  writes: string[];
  steps: ActionIr[];
};

export type StaleWriteFlow = {
  kind: 'stale-write';
  id: string;
  cell: string;
  cellName: string;
  file: string;
  line: number;
  cells: ModelCell[];
  start: ActionIr;
  resolve: ActionIr;
  editors: ActionIr[];
  optOutLastWriteWins: boolean;
};

export type StaleNavFlow = {
  kind: 'stale-nav';
  id: string;
  file: string;
  line: number;
  cells: ModelCell[];
  start: ActionIr;
  resolve: ActionIr;
  navigate: ActionIr;
};

export type FormHalfApplyFlow = {
  kind: 'form-half-apply';
  id: string;
  file: string;
  line: number;
  cells: ModelCell[];
  start: ActionIr;
  resolve: ActionIr;
  watch: string[];
};

export type Flow = LifecycleAsyncFlow | StaleWriteFlow | StaleNavFlow | FormHalfApplyFlow;

export type FlowSlice = Flow & { bounds: Bounds };

export type AppModel = {
  bounds: Bounds;
  components: ComponentIr[];
  cells: CellIr[];
  flows: Flow[];
  errors: string[];
};

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const LAST_WRITE_WINS = /svelte-tla-ignore:\s*last-write-wins/;
const TIMER_START = new Set(['setTimeout', 'setInterval', 'requestAnimationFrame', 'queueMicrotask']);
const TIMER_CANCEL = new Set(['clearTimeout', 'clearInterval', 'cancelAnimationFrame']);

function asNode(value: unknown): AstNode | undefined {
  return value && typeof value === 'object' && typeof (value as AstNode).type === 'string' ? (value as AstNode) : undefined;
}

function identName(node: AstNode | undefined): string | undefined {
  return node?.type === 'Identifier' && typeof node.name === 'string' ? node.name : undefined;
}

function calleeName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier') return identName(node);
  if (node.type === 'MemberExpression' && !node.computed) {
    const object = identName(asNode(node.object));
    const property = identName(asNode(node.property));
    if (object && property) return `${object}.${property}`;
    return property;
  }
  return undefined;
}

function patternNames(node: AstNode | undefined): string[] {
  if (!node) return [];
  if (node.type === 'Identifier' && typeof node.name === 'string') return [node.name];
  if (node.type === 'AssignmentPattern') return patternNames(asNode(node.left));
  if (node.type === 'RestElement') return patternNames(asNode(node.argument));
  if (node.type === 'ObjectPattern') {
    const names: string[] = [];
    for (const item of Array.isArray(node.properties) ? node.properties : []) {
      const prop = asNode(item);
      if (!prop) continue;
      if (prop.type === 'RestElement') names.push(...patternNames(prop));
      else names.push(...patternNames(asNode(prop.value)));
    }
    return names;
  }
  if (node.type === 'ArrayPattern') {
    const names: string[] = [];
    for (const item of Array.isArray(node.elements) ? node.elements : []) names.push(...patternNames(asNode(item)));
    return names;
  }
  return [];
}

function runeName(node: AstNode | undefined): string | undefined {
  if (!node || node.type !== 'CallExpression') return undefined;
  return calleeName(asNode(node.callee));
}

function lineOf(file: ParsedFile, node: AstNode): number {
  return positionOf(node, file.lineOffset).line;
}

function bodyOf(fn: AstNode | undefined): AstNode[] {
  if (!fn) return [];
  const body = asNode(fn.body);
  if (!body) return [];
  if (body.type === 'BlockStatement') {
    return (Array.isArray(body.body) ? body.body : []).map(asNode).filter((item): item is AstNode => Boolean(item));
  }
  return [{ type: 'ExpressionStatement', expression: body, start: body.start, end: body.end }];
}

function importedLocals(program: AstNode, source: string, exported: string): Set<string> {
  const names = new Set<string>();
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node || node.type !== 'ImportDeclaration') continue;
    const spec = asNode(node.source);
    if (!spec || spec.value !== source) continue;
    for (const item of Array.isArray(node.specifiers) ? node.specifiers : []) {
      const specifier = asNode(item);
      if (!specifier) continue;
      if (specifier.type === 'ImportSpecifier' && identName(asNode(specifier.imported)) === exported) {
        const local = identName(asNode(specifier.local));
        if (local) names.add(local);
      }
      if (specifier.type === 'ImportNamespaceSpecifier' || specifier.type === 'ImportDefaultSpecifier') {
        const local = identName(asNode(specifier.local));
        if (local) names.add(`${local}.${exported}`);
      }
    }
  }
  return names;
}

type ImportBinding = {
  local: string;
  source: string;
  imported: string;
  kind: 'default' | 'named' | 'namespace';
};

function importBindings(program: AstNode): ImportBinding[] {
  const out: ImportBinding[] = [];
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node || node.type !== 'ImportDeclaration') continue;
    const source = asNode(node.source)?.value;
    if (typeof source !== 'string') continue;
    for (const item of Array.isArray(node.specifiers) ? node.specifiers : []) {
      const specifier = asNode(item);
      if (!specifier) continue;
      const local = identName(asNode(specifier.local));
      if (!local) continue;
      if (specifier.type === 'ImportDefaultSpecifier') out.push({ local, source, imported: 'default', kind: 'default' });
      else if (specifier.type === 'ImportNamespaceSpecifier') out.push({ local, source, imported: '*', kind: 'namespace' });
      else if (specifier.type === 'ImportSpecifier') {
        out.push({ local, source, imported: identName(asNode(specifier.imported)) ?? local, kind: 'named' });
      }
    }
  }
  return out;
}

function isExternalSource(source: string): boolean {
  return !source.startsWith('.') && !source.startsWith('/') && !source.startsWith('$');
}

const parseLooseCache = new Map<string, ParsedFile | null>();

function parseLoose(abs: string, source: string, root: string): ParsedFile | undefined {
  const cached = parseLooseCache.get(abs);
  if (cached !== undefined) return cached ?? undefined;
  let parsed: ParsedFile | undefined;
  try {
    if (abs.endsWith('.svelte')) {
      const ast = parse(source, { modern: true, filename: abs }) as {
        instance?: { content?: unknown } | null;
        module?: { content?: unknown } | null;
        fragment?: unknown;
      };
      const programs: AstNode[] = [];
      if (asNode(ast.instance?.content)) programs.push(asNode(ast.instance?.content)!);
      if (asNode(ast.module?.content)) programs.push(asNode(ast.module?.content)!);
      const file: ParsedFile = {
        file: relative(root, abs) || abs,
        abs,
        source,
        lineOffset: 0,
        astOffset: 0,
        programs
      };
      const fragment = asNode(ast.fragment);
      if (fragment) file.template = fragment;
      parsed = file;
    } else {
      const ts = abs.endsWith('.ts') || abs.endsWith('.svelte.ts');
      const open = ts ? '<script module lang="ts">' : '<script module>';
      const wrapped = `${open}\n${source}\n</script>`;
      const ast = parse(wrapped, { modern: true, filename: abs }) as { module?: { content?: unknown } | null };
      const programs: AstNode[] = [];
      if (asNode(ast.module?.content)) programs.push(asNode(ast.module?.content)!);
      parsed = {
        file: relative(root, abs) || abs,
        abs,
        source,
        lineOffset: 1,
        astOffset: open.length + 1,
        programs
      };
    }
  } catch {
    parsed = undefined;
  }
  parseLooseCache.set(abs, parsed ?? null);
  return parsed;
}

function resolveLocalFile(fromAbs: string, spec: string, files: ParsedFile[]): ParsedFile | undefined {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return undefined;
  const base = spec.startsWith('/') ? spec : resolve(dirname(fromAbs), spec);
  const candidates = [base];
  if (base.endsWith('.js')) {
    candidates.push(base.slice(0, -3) + '.ts', base.slice(0, -3) + '.svelte.ts', base.slice(0, -3) + '.svelte');
  }
  for (const ext of ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js']) {
    candidates.push(base + ext);
    candidates.push(join(base, 'index' + ext));
  }
  const byAbs = new Map(files.map((file) => [file.abs, file]));
  for (const candidate of candidates) {
    const hit = byAbs.get(candidate);
    if (hit) return hit;
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const source = readFileSync(candidate, 'utf8');
      const parsed = parseLoose(candidate, source, files[0] ? dirname(files[0].abs) : dirname(candidate));
      if (parsed) return parsed;
    } catch {
      continue;
    }
  }
  return undefined;
}

function libRelPath(spec: string): string | undefined {
  if (spec === '$lib' || spec === '#lib') return 'src/lib';
  if (spec.startsWith('$lib/')) return `src/lib/${spec.slice(5)}`;
  if (spec.startsWith('#lib/')) return `src/lib/${spec.slice(5)}`;
  return undefined;
}

function repoRoot(fromAbs: string, files: ParsedFile[]): string {
  for (const file of files) {
    if (file.abs.endsWith(file.file)) return file.abs.slice(0, file.abs.length - file.file.length).replace(/[\\/]$/, '') || '/';
  }
  return dirname(fromAbs);
}

const resolveImportCache = new WeakMap<ParsedFile[], Map<string, ParsedFile | null>>();

function resolveImportFile(fromAbs: string, spec: string, files: ParsedFile[]): ParsedFile | undefined {
  let cache = resolveImportCache.get(files);
  if (!cache) {
    cache = new Map();
    resolveImportCache.set(files, cache);
  }
  const key = `${fromAbs}\0${spec}`;
  if (cache.has(key)) return cache.get(key) ?? undefined;
  const resolved = resolveImportFileUncached(fromAbs, spec, files);
  cache.set(key, resolved ?? null);
  return resolved;
}

function resolveImportFileUncached(fromAbs: string, spec: string, files: ParsedFile[]): ParsedFile | undefined {
  const local = resolveLocalFile(fromAbs, spec, files);
  if (local) return local;
  const rel = libRelPath(spec);
  if (!rel) return undefined;
  const byFile = new Map(files.map((file) => [file.file.replace(/\\/g, '/'), file]));
  const bases = [rel, rel.replace(/^src\//, '')];
  const candidates: string[] = [];
  for (const base of bases) {
    for (const ext of ['', '.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js']) {
      const hit = byFile.get(base + ext);
      if (hit) return hit;
      candidates.push(base + ext);
    }
    for (const ext of ['.ts', '.js', '.svelte', '.svelte.ts', '.svelte.js']) {
      const hit = byFile.get(`${base}/index${ext}`);
      if (hit) return hit;
      candidates.push(`${base}/index${ext}`);
    }
  }
  const root = repoRoot(fromAbs, files);
  for (const candidate of candidates) {
    const abs = join(root, candidate);
    if (!existsSync(abs)) continue;
    try {
      const parsed = parseLoose(abs, readFileSync(abs, 'utf8'), root);
      if (parsed) return parsed;
    } catch {
      continue;
    }
  }
  return undefined;
}

const functionIndexCache = new WeakMap<AstNode, Map<string, AstNode>>();

function functionIndex(program: AstNode): Map<string, AstNode> {
  const cached = functionIndexCache.get(program);
  if (cached) return cached;
  const index = new Map<string, AstNode>();
  walkAst(program, (node) => {
    if (node.type === 'FunctionDeclaration') {
      const name = identName(asNode(node.id));
      if (name && !index.has(name)) index.set(name, node);
      return;
    }
    if (node.type !== 'VariableDeclarator') return;
    const name = identName(asNode(node.id));
    const init = asNode(node.init);
    if (
      name &&
      !index.has(name) &&
      init &&
      (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')
    ) {
      index.set(name, init);
    }
  });
  let grew = true;
  while (grew) {
    grew = false;
    walkAst(program, (node) => {
      if (node.type !== 'VariableDeclarator') return;
      const name = identName(asNode(node.id));
      const init = asNode(node.init);
      const target = identName(init);
      if (!name || !target || index.has(name) || !index.has(target)) return;
      index.set(name, index.get(target)!);
      grew = true;
    });
  }
  functionIndexCache.set(program, index);
  return index;
}

function canonicalFunctionName(program: AstNode, name: string): string {
  const fn = functionIndex(program).get(name);
  if (!fn) return name;
  for (const item of namedFunctions(program)) {
    if (item.fn === fn) return item.name;
  }
  return name;
}

type ResolvedCallable = {
  fn: AstNode;
  program: AstNode;
  file: ParsedFile;
};

type ClassSurface = {
  file: ParsedFile;
  className: string;
  cells: string[];
  fields: string[];
  methods: { name: string; fn: AstNode; async: boolean }[];
};

let extractFiles: ParsedFile[] = [];
let extractOwner: ParsedFile | undefined;

function functionFromArg(program: AstNode, arg: AstNode | undefined): AstNode | undefined {
  if (!arg) return undefined;
  if (FUNCTION_TYPES.has(arg.type) && arg.type !== 'FunctionDeclaration') return arg;
  const name = identName(arg);
  if (name) {
    const local = functionIndex(program).get(name);
    if (local) return local;
  } else if (arg.type !== 'MemberExpression' && arg.type !== 'CallExpression') {
    return undefined;
  }
  if (!extractOwner) return undefined;
  return resolveCallable(extractOwner, extractFiles, program, arg)?.fn;
}

function functionNamedInFile(file: ParsedFile, name: string): AstNode | undefined {
  for (const program of file.programs) {
    const found = functionIndex(program).get(name);
    if (found) return found;
  }
  if (!extractFiles.length) return undefined;
  return resolveCallable(file, extractFiles, file.programs[0] ?? { type: 'Program', body: [], start: 0, end: 0 }, {
    type: 'Identifier',
    name,
    start: 0,
    end: 0
  })?.fn;
}

const fileBindingsCache = new WeakMap<ParsedFile, ImportBinding[]>();

function fileBindings(file: ParsedFile): ImportBinding[] {
  const cached = fileBindingsCache.get(file);
  if (cached) return cached;
  const bindings = file.programs.flatMap((program) => importBindings(program));
  fileBindingsCache.set(file, bindings);
  return bindings;
}

function exportedFunction(file: ParsedFile, name: string): ResolvedCallable | undefined {
  for (const program of file.programs) {
    if (name === 'default') {
      for (const stmt of Array.isArray(program.body) ? program.body : []) {
        const node = asNode(stmt);
        if (!node || node.type !== 'ExportDefaultDeclaration') continue;
        const decl = asNode(node.declaration);
        if (!decl) continue;
        if (FUNCTION_TYPES.has(decl.type)) return { fn: decl, program, file };
        const local = identName(decl);
        const found = local ? functionIndex(program).get(local) : undefined;
        if (found) return { fn: found, program, file };
      }
      continue;
    }
    const exported = exportedCallable(program, name);
    if (exported) return { fn: exported, program, file };
    const init = exportedInitSafe(program, name);
    if (init && FUNCTION_TYPES.has(init.type)) return { fn: init, program, file };
  }
  return undefined;
}

function exportedCallable(program: AstNode, name: string): AstNode | undefined {
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    if (node.type === 'ExportNamedDeclaration') {
      const decl = asNode(node.declaration);
      if (decl?.type === 'FunctionDeclaration' && identName(asNode(decl.id)) === name) return decl;
      if (decl?.type === 'VariableDeclaration') {
        for (const item of Array.isArray(decl.declarations) ? decl.declarations : []) {
          const part = asNode(item);
          const init = asNode(part?.init);
          if (identName(asNode(part?.id)) === name && init && FUNCTION_TYPES.has(init.type)) return init;
        }
      }
      for (const item of Array.isArray(node.specifiers) ? node.specifiers : []) {
        const spec = asNode(item);
        const exported = identName(asNode(spec?.exported)) ?? identName(asNode(spec?.local));
        const local = identName(asNode(spec?.local));
        if (exported !== name || !local) continue;
        const found = topLevelFunction(program, local);
        if (found) return found;
      }
    }
  }
  return topLevelFunction(program, name);
}

function topLevelFunction(program: AstNode, name: string): AstNode | undefined {
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    const decl = node.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : node;
    if (!decl) continue;
    if (decl.type === 'FunctionDeclaration' && identName(asNode(decl.id)) === name) return decl;
    if (decl.type !== 'VariableDeclaration') continue;
    for (const item of Array.isArray(decl.declarations) ? decl.declarations : []) {
      const part = asNode(item);
      const init = asNode(part?.init);
      if (identName(asNode(part?.id)) === name && init && FUNCTION_TYPES.has(init.type)) return init;
    }
  }
  return undefined;
}

function defaultExportName(file: ParsedFile): string | undefined {
  for (const program of file.programs) {
    for (const stmt of Array.isArray(program.body) ? program.body : []) {
      const node = asNode(stmt);
      if (!node || node.type !== 'ExportDefaultDeclaration') continue;
      const decl = asNode(node.declaration);
      return identName(decl) ?? identName(asNode(decl?.id));
    }
  }
  return undefined;
}

function exportedInitSafe(program: AstNode, name: string): AstNode | undefined {
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    const decl =
      node.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : node.type === 'VariableDeclaration' ? node : undefined;
    if (!decl || decl.type !== 'VariableDeclaration') continue;
    for (const item of Array.isArray(decl.declarations) ? decl.declarations : []) {
      const part = asNode(item);
      if (identName(asNode(part?.id)) === name) return asNode(part?.init);
    }
  }
  return undefined;
}

function lookupInitInFile(file: ParsedFile, name: string): { init: AstNode; program: AstNode } | undefined {
  for (const program of file.programs) {
    const init = lookupRawInit(program, name);
    if (init) return { init, program };
  }
  return undefined;
}

function objectAssignSources(node: AstNode | undefined): AstNode[] {
  if (!node || node.type !== 'CallExpression') return [];
  const callee = asNode(node.callee);
  const isAssign =
    (callee?.type === 'MemberExpression' &&
      identName(asNode(callee.object)) === 'Object' &&
      identName(asNode(callee.property)) === 'assign') ||
    identName(callee) === 'assign';
  if (!isAssign) return [];
  return (Array.isArray(node.arguments) ? node.arguments : []).map(asNode).filter((item): item is AstNode => Boolean(item));
}

function propertyFunction(
  owner: ResolvedCallable,
  object: AstNode | undefined,
  prop: string
): ResolvedCallable | undefined {
  if (!object) return undefined;
  if (object.type === 'Identifier') {
    const named = identName(object);
    const init = named ? lookupRawInit(owner.program, named) : undefined;
    return propertyFunction(owner, init, prop);
  }
  for (const source of objectAssignSources(object)) {
    const hit = propertyFunction(owner, source, prop);
    if (hit) return hit;
  }
  if (object.type !== 'ObjectExpression') return undefined;
  const value = objectPropNode(object, prop);
  if (!value) return undefined;
  if (FUNCTION_TYPES.has(value.type)) return { fn: value, program: owner.program, file: owner.file };
  if (value.type === 'Identifier') {
    const named = identName(value);
    const fn = named ? functionIndex(owner.program).get(named) : undefined;
    if (fn) return { fn, program: owner.program, file: owner.file };
  }
  return undefined;
}

function factoryReturnFunction(factory: ResolvedCallable, prop?: string): ResolvedCallable | undefined {
  for (const value of collectReturns(factory.fn)) {
    if (!prop && FUNCTION_TYPES.has(value.type)) return { fn: value, program: factory.program, file: factory.file };
    if (!prop && value.type === 'Identifier') {
      const named = identName(value);
      const fn = named ? functionIndex(factory.program).get(named) : undefined;
      if (fn) return { fn, program: factory.program, file: factory.file };
    }
    if (prop) {
      const hit = propertyFunction(factory, value, prop);
      if (hit) return hit;
    }
  }
  return undefined;
}

const resolveCallableCache = new WeakMap<ParsedFile, WeakMap<AstNode, ResolvedCallable | null>>();

function resolveCallable(
  file: ParsedFile,
  files: ParsedFile[],
  program: AstNode,
  expr: AstNode | undefined
): ResolvedCallable | undefined {
  if (!expr) return undefined;
  let byExpr = resolveCallableCache.get(file);
  if (!byExpr) {
    byExpr = new WeakMap();
    resolveCallableCache.set(file, byExpr);
  }
  const cached = byExpr.get(expr);
  if (cached !== undefined) return cached ?? undefined;
  const resolved = resolveCallableUncached(file, files, program, expr);
  if (typeof expr.start === 'number' && expr.start !== 0) byExpr.set(expr, resolved ?? null);
  return resolved;
}

function resolveCallableUncached(
  file: ParsedFile,
  files: ParsedFile[],
  program: AstNode,
  expr: AstNode
): ResolvedCallable | undefined {
  if (FUNCTION_TYPES.has(expr.type) && expr.type !== 'FunctionDeclaration') {
    return { fn: expr, program, file };
  }
  if (expr.type === 'Identifier') {
    const name = identName(expr);
    if (!name) return undefined;
    for (const scope of file.programs) {
      const local = functionIndex(scope).get(name);
      if (local) return { fn: local, program: scope, file };
    }
    const binding = fileBindings(file).find((item) => item.local === name);
    if (!binding) return undefined;
    const target = resolveImportFile(file.abs, binding.source, files);
    if (!target) return undefined;
    return exportedFunction(target, binding.kind === 'default' ? 'default' : binding.imported);
  }
  if (expr.type === 'CallExpression') {
    const factory = resolveCallable(file, files, program, asNode(expr.callee));
    return factory ? factoryReturnFunction(factory) : undefined;
  }
  if (expr.type === 'MemberExpression' && !expr.computed) {
    const object = asNode(expr.object);
    const prop = identName(asNode(expr.property));
    if (!object || !prop) return undefined;
    const objectName = identName(object);
    if (objectName) {
      const binding = fileBindings(file).find((item) => item.local === objectName);
      if (binding?.kind === 'namespace') {
        const target = resolveImportFile(file.abs, binding.source, files);
        return target ? exportedFunction(target, prop) : undefined;
      }
      if (binding) {
        const target = resolveImportFile(file.abs, binding.source, files);
        if (target) {
          const exported = exportedFunction(target, prop);
          if (exported) return exported;
          for (const scope of target.programs) {
            const init = exportedInitSafe(scope, binding.kind === 'default' ? 'default' : binding.imported);
            const owner = { fn: init ?? scope, program: scope, file: target };
            const hit = propertyFunction(owner, init, prop);
            if (hit) return hit;
          }
        }
      }
      const localInit = lookupInitInFile(file, objectName);
      if (localInit?.init.type === 'CallExpression') {
        const factory = resolveCallable(file, files, localInit.program, asNode(localInit.init.callee));
        if (factory) {
          const hit = factoryReturnFunction(factory, prop);
          if (hit) return hit;
        }
      }
      if (localInit?.init.type === 'Identifier') {
        return resolveCallable(file, files, localInit.program, {
          type: 'MemberExpression',
          object: localInit.init,
          property: expr.property,
          computed: false,
          start: expr.start,
          end: expr.end
        });
      }
      if (localInit?.init.type === 'ObjectExpression') {
        return propertyFunction({ fn: localInit.init, program: localInit.program, file }, localInit.init, prop);
      }
    }
    if (object.type === 'CallExpression') {
      const factory = resolveCallable(file, files, program, asNode(object.callee));
      return factory ? factoryReturnFunction(factory, prop) : undefined;
    }
  }
  return undefined;
}

function resolveAttachment(
  file: ParsedFile,
  files: ParsedFile[],
  expr: AstNode | undefined
): ResolvedCallable | undefined {
  if (!expr) return undefined;
  const program = file.programs[0] ?? { type: 'Program', body: [], start: 0, end: 0 };
  if (expr.type === 'ArrowFunctionExpression' || expr.type === 'FunctionExpression') {
    return { fn: expr, program, file };
  }
  return resolveCallable(file, files, program, expr);
}

function classSurfaces(file: ParsedFile): ClassSurface[] {
  const out: ClassSurface[] = [];
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') return;
      const className = identName(asNode(node.id)) ?? (node.type === 'ClassExpression' ? 'default' : undefined);
      if (!className) return;
      const body = asNode(node.body);
      const cells: string[] = [];
      const fields: string[] = [];
      const methods: ClassSurface['methods'] = [];
      for (const item of Array.isArray(body?.body) ? body.body : []) {
        const member = asNode(item);
        if (!member) continue;
        if (member.type === 'PropertyDefinition' || member.type === 'FieldDefinition') {
          const initName = runeName(asNode(member.value));
          const field = identName(asNode(member.key)) ?? (asNode(member.key)?.type === 'Literal' ? String(asNode(member.key)?.value) : undefined);
          if (field) fields.push(field);
          if (field && (initName === '$state' || initName === '$state.raw')) cells.push(field);
          const value = asNode(member.value);
          if (field && value && FUNCTION_TYPES.has(value.type)) {
            methods.push({ name: field, fn: value, async: Boolean(value.async) || containsAwait(value) });
          }
        }
        if (member.type === 'MethodDefinition') {
          const name = identName(asNode(member.key)) ?? (asNode(member.key)?.type === 'Literal' ? String(asNode(member.key)?.value) : undefined);
          const fn = asNode(member.value);
          if (name && fn && name !== 'constructor') {
            methods.push({ name, fn, async: Boolean(fn.async) || containsAwait(fn) });
          }
        }
      }
      if (cells.length > 0) out.push({ file, className, cells, fields, methods });
    });
  }
  return out;
}

function classFieldInit(file: ParsedFile, className: string, field: string, ctx: PrintCtx): string {
  for (const program of file.programs) {
    let init = '0';
    walkAst(program, (node) => {
      if (node.type !== 'ClassDeclaration' && node.type !== 'ClassExpression') return;
      if ((identName(asNode(node.id)) ?? 'default') !== className) return;
      const body = asNode(node.body);
      for (const item of Array.isArray(body?.body) ? body.body : []) {
        const member = asNode(item);
        if (!member || (member.type !== 'PropertyDefinition' && member.type !== 'FieldDefinition')) continue;
        const name = identName(asNode(member.key));
        if (name === field) init = literalInit(asNode(member.value), ctx);
      }
    });
    if (init !== '0') return init;
  }
  return '0';
}

function componentClassInstances(
  file: ParsedFile,
  files: ParsedFile[]
): Array<{ local: string; surface: ClassSurface }> {
  const found: Array<{ local: string; surface: ClassSurface }> = [];
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'VariableDeclarator') return;
      const local = identName(asNode(node.id));
      const init = asNode(node.init);
      if (!local || init?.type !== 'NewExpression') return;
      const className = identName(asNode(init.callee));
      if (!className) return;
      const localSurface = classSurfaces(file).find((item) => item.className === className);
      if (localSurface) {
        found.push({ local, surface: localSurface });
        return;
      }
      const binding = fileBindings(file).find((item) => item.local === className);
      if (!binding) return;
      const target = resolveImportFile(file.abs, binding.source, files);
      if (!target) return;
      const exported = binding.kind === 'default' ? defaultExportName(target) : binding.imported;
      const surface = classSurfaces(target).find(
        (item) => item.className === exported || item.className === className
      );
      if (surface) found.push({ local, surface });
    });
  }
  return found;
}

function templateUsesInstance(file: ParsedFile, local: string): boolean {
  if (!file.template) return false;
  let found = false;
  walkAst(file.template, (node) => {
    if (found) return;
    if (identName(node) === local) found = true;
    if (node.type === 'MemberExpression' && identName(asNode(node.object)) === local) found = true;
  });
  if (found) return true;
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (found) return;
      if (node.type === 'MemberExpression' && identName(asNode(node.object)) === local) found = true;
    });
  }
  return found;
}

function collectNamedFunctions(node: AstNode, out: Array<{ name: string; fn: AstNode }>): void {
  if (node.type === 'FunctionDeclaration' && identName(asNode(node.id))) {
    out.push({ name: identName(asNode(node.id))!, fn: node });
  }
  if (node.type === 'VariableDeclaration') {
    for (const item of Array.isArray(node.declarations) ? node.declarations : []) {
      const decl = asNode(item);
      const name = identName(asNode(decl?.id));
      const init = asNode(decl?.init);
      if (name && init && FUNCTION_TYPES.has(init.type)) out.push({ name, fn: init });
      if (name === 'actions' && init?.type === 'ObjectExpression') {
        for (const prop of Array.isArray(init.properties) ? init.properties : []) {
          const entry = asNode(prop);
          const key = identName(asNode(entry?.key)) ?? (asNode(entry?.key)?.type === 'Literal' ? String(asNode(entry?.key)?.value) : undefined);
          const value = asNode(entry?.value);
          if (key && value && FUNCTION_TYPES.has(value.type)) out.push({ name: key, fn: value });
        }
      }
    }
  }
}

function namedFunctions(program: AstNode): Array<{ name: string; fn: AstNode }> {
  const out: Array<{ name: string; fn: AstNode }> = [];
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    if (node.type === 'ExportNamedDeclaration') {
      const decl = asNode(node.declaration);
      if (decl) collectNamedFunctions(decl, out);
      continue;
    }
    collectNamedFunctions(node, out);
  }
  return out;
}

function collectReturns(fn: AstNode): AstNode[] {
  const body = asNode(fn.body);
  if (!body) return [];
  if (fn.type === 'ArrowFunctionExpression' && fn.expression) return [body];
  const returns: AstNode[] = [];
  walkAst(body, (node) => {
    if (node !== body && FUNCTION_TYPES.has(node.type)) return;
    if (node.type === 'ReturnStatement' && asNode(node.argument)) returns.push(asNode(node.argument)!);
  });
  return returns;
}

function cleanupFunctions(fn: AstNode, program: AstNode): AstNode[] {
  const cleanups: AstNode[] = [];
  for (const value of collectReturns(fn)) {
    if (value.type === 'ArrowFunctionExpression' || value.type === 'FunctionExpression') cleanups.push(value);
    else {
      const resolved = functionFromArg(program, value);
      if (resolved) cleanups.push(resolved);
    }
  }
  return cleanups;
}

let analysisOwner: ParsedFile | undefined;
let thenCallbackCache = new Map<AstNode, AstNode[]>();
let asyncWorkCache = new Map<AstNode, boolean>();
let helperAsyncCache = new Map<AstNode, AstNode[]>();
let calleeCache = new Map<AstNode, AstNode[]>();
let timerCallbackCache = new Map<AstNode, AstNode[]>();
let importCallbackCache = new Map<AstNode, AstNode[]>();
const asyncWorkVisiting = new Set<AstNode>();
const thenCallbackVisiting = new Set<AstNode>();
const timerCallbackVisiting = new Set<AstNode>();
const importCallbackVisiting = new Set<AstNode>();

function syncAnalysisCache(): void {
  if (analysisOwner === extractOwner) return;
  analysisOwner = extractOwner;
  thenCallbackCache = new Map();
  asyncWorkCache = new Map();
  helperAsyncCache = new Map();
  calleeCache = new Map();
  timerCallbackCache = new Map();
  importCallbackCache = new Map();
}

function resolvedCallee(fn: AstNode, program: AstNode, expr: AstNode | undefined): AstNode | undefined {
  return (
    functionFromArg(program, expr) ??
    functionFromArg(fn, expr) ??
    (extractOwner ? resolveCallable(extractOwner, extractFiles, program, expr)?.fn : undefined)
  );
}

function calleesOf(fn: AstNode, program: AstNode): AstNode[] {
  syncAnalysisCache();
  const cached = calleeCache.get(fn);
  if (cached) return cached;
  const found: AstNode[] = [];
  const add = (node: AstNode | undefined) => {
    if (node && !found.includes(node)) found.push(node);
  };
  walkAst(fn, (node) => {
    if (node.type !== 'CallExpression' && node.type !== 'NewExpression') return;
    for (const item of Array.isArray(node.arguments) ? node.arguments : []) {
      const arg = asNode(item);
      if (!arg) continue;
      if (FUNCTION_TYPES.has(arg.type)) add(arg);
      else add(resolvedCallee(fn, program, arg));
    }
    add(resolvedCallee(fn, program, asNode(node.callee)));
  });
  calleeCache.set(fn, found);
  return found;
}

function thenCallbacks(fn: AstNode, program: AstNode, followCallees = true): AstNode[] {
  const found: AstNode[] = [];
  walkAst(fn, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    const method = callee?.type === 'MemberExpression' ? identName(asNode(callee.property)) : calleeName(callee);
    const isThen = method === 'then' || method === 'catch' || method === 'finally';
    if (!isThen) return;
    const arg = asNode(Array.isArray(node.arguments) ? node.arguments[0] : undefined);
    if (arg && FUNCTION_TYPES.has(arg.type)) found.push(arg);
  });
  if (!followCallees) return found.sort((left, right) => Number(left.start ?? 0) - Number(right.start ?? 0));
  syncAnalysisCache();
  const cached = thenCallbackCache.get(fn);
  if (cached) return cached;
  if (thenCallbackVisiting.has(fn)) return [];
  thenCallbackVisiting.add(fn);
  for (const callee of calleesOf(fn, program)) {
    for (const item of thenCallbacks(callee, program)) {
      if (!found.includes(item)) found.push(item);
    }
  }
  thenCallbackVisiting.delete(fn);
  const sorted = found.sort((left, right) => Number(left.start ?? 0) - Number(right.start ?? 0));
  thenCallbackCache.set(fn, sorted);
  return sorted;
}

function thenMethod(node: AstNode, program: AstNode, fn: AstNode): string | undefined {
  let method: string | undefined;
  const visit = (root: AstNode) => {
    walkAst(root, (part) => {
      if (part.type !== 'CallExpression' || method) return;
      const callee = asNode(part.callee);
      const name = callee?.type === 'MemberExpression' ? identName(asNode(callee.property)) : calleeName(callee);
      if (name !== 'then' && name !== 'catch' && name !== 'finally') return;
      const arg = asNode(Array.isArray(part.arguments) ? part.arguments[0] : undefined);
      if (arg === node) method = name;
    });
  };
  visit(fn);
  if (!method) visit(program);
  return method;
}

function timerCallbacks(fn: AstNode, program: AstNode, followCallees = true): AstNode[] {
  const found: AstNode[] = [];
  walkAst(fn, (node) => {
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (!name || !TIMER_START.has(name)) return;
      const arg = asNode(Array.isArray(node.arguments) ? node.arguments[0] : undefined);
      if (arg && FUNCTION_TYPES.has(arg.type)) found.push(arg);
      else if (arg) {
        const resolved = functionFromArg(program, arg);
        if (resolved) found.push(resolved);
      }
      return;
    }
    if (node.type !== 'AssignmentExpression') return;
    const left = asNode(node.left);
    if (left?.type !== 'MemberExpression' || left.computed) return;
    const prop = identName(asNode(left.property));
    if (prop !== 'onload' && prop !== 'onreadystatechange') return;
    const right = asNode(node.right);
    if (right && FUNCTION_TYPES.has(right.type)) found.push(right);
    else if (right) {
      const resolved = functionFromArg(program, right) ?? functionFromArg(fn, right);
      if (resolved) found.push(resolved);
    }
  });
  if (!followCallees) return found;
  syncAnalysisCache();
  const cached = timerCallbackCache.get(fn);
  if (cached) return cached;
  if (timerCallbackVisiting.has(fn)) return found;
  timerCallbackVisiting.add(fn);
  for (const callee of calleesOf(fn, program)) {
    for (const item of timerCallbacks(callee, program)) {
      if (!found.includes(item)) found.push(item);
    }
  }
  timerCallbackVisiting.delete(fn);
  timerCallbackCache.set(fn, found);
  return found;
}

function importCallbacks(fn: AstNode, program: AstNode, followCallees = true): AstNode[] {
  const found: AstNode[] = [];
  let sawImport = false;
  walkAst(fn, (node) => {
    if (node.type === 'ImportExpression') sawImport = true;
    if (node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    if (callee?.type !== 'MemberExpression' || identName(asNode(callee.property)) !== 'then') return;
    const object = asNode(callee.object);
    if (object?.type !== 'ImportExpression' && object?.type !== 'AwaitExpression') return;
    const arg = asNode(Array.isArray(node.arguments) ? node.arguments[0] : undefined);
    if (arg && FUNCTION_TYPES.has(arg.type)) found.push(arg);
  });
  if (!followCallees) {
    if (sawImport) {
      for (const cb of thenCallbacks(fn, program, false)) found.push(cb);
    }
    return found;
  }
  syncAnalysisCache();
  const cached = importCallbackCache.get(fn);
  if (cached) return cached;
  if (importCallbackVisiting.has(fn)) return [];
  importCallbackVisiting.add(fn);
  for (const callee of calleesOf(fn, program)) {
    for (const item of importCallbacks(callee, program)) {
      if (!found.includes(item)) found.push(item);
    }
    if (!sawImport && importTreeHasImport(callee, program)) sawImport = true;
  }
  if (sawImport) {
    for (const cb of thenCallbacks(fn, program)) found.push(cb);
  }
  importCallbackVisiting.delete(fn);
  importCallbackCache.set(fn, found);
  return found;
}

function importTreeHasImport(fn: AstNode, program: AstNode, seen = new Set<AstNode>()): boolean {
  if (seen.has(fn)) return false;
  seen.add(fn);
  let found = false;
  walkAst(fn, (node) => {
    if (node.type === 'ImportExpression') found = true;
  });
  if (found) return true;
  for (const callee of calleesOf(fn, program)) {
    if (importTreeHasImport(callee, program, seen)) return true;
  }
  return false;
}

function localAsyncWork(fn: AstNode): boolean {
  let found = Boolean(fn.async);
  walkAst(fn, (node) => {
    if (found) return;
    if (node.type === 'AwaitExpression' || node.type === 'ImportExpression') found = true;
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (
        name === 'fetch' ||
        name === 'then' ||
        name === 'XMLHttpRequest' ||
        name?.endsWith('.then') ||
        name?.endsWith('.getUserMedia') ||
        (name !== undefined && TIMER_START.has(name))
      ) {
        found = true;
      }
    }
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'then') found = true;
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'getUserMedia') found = true;
    if (node.type === 'MemberExpression' && (identName(asNode(node.property)) === 'onload' || identName(asNode(node.property)) === 'onreadystatechange')) found = true;
    if (node.type === 'NewExpression' && calleeName(asNode(node.callee)) === 'XMLHttpRequest') found = true;
  });
  return found;
}

function hasAsyncWork(fn: AstNode, program: AstNode): boolean {
  syncAnalysisCache();
  const cached = asyncWorkCache.get(fn);
  if (cached !== undefined) return cached;
  if (asyncWorkVisiting.has(fn)) return false;
  asyncWorkVisiting.add(fn);
  let found = localAsyncWork(fn);
  if (!found) {
    for (const callee of calleesOf(fn, program)) {
      if (hasAsyncWork(callee, program)) {
        found = true;
        break;
      }
    }
  }
  asyncWorkVisiting.delete(fn);
  asyncWorkCache.set(fn, found);
  return found;
}

function helperAsyncFns(fn: AstNode, program: AstNode): AstNode[] {
  syncAnalysisCache();
  const cached = helperAsyncCache.get(fn);
  if (cached) return cached;
  const found: AstNode[] = [];
  walkAst(fn, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    const local =
      functionFromArg(program, callee) ??
      functionFromArg(fn, callee) ??
      (extractOwner ? resolveCallable(extractOwner, extractFiles, program, callee)?.fn : undefined);
    if (local && hasAsyncWork(local, program)) found.push(local);
  });
  helperAsyncCache.set(fn, found);
  return found;
}

function calledFromOwnBody(fn: AstNode, helper: AstNode, program: AstNode): boolean {
  let found = false;
  const visit = (node: AstNode | undefined) => {
    if (!node || found) return;
    if (node !== fn && FUNCTION_TYPES.has(node.type)) return;
    if (node.type === 'CallExpression') {
      const callee = asNode(node.callee);
      const local =
        functionFromArg(program, callee) ??
        functionFromArg(fn, callee) ??
        (extractOwner ? resolveCallable(extractOwner, extractFiles, program, callee)?.fn : undefined);
      if (local === helper) found = true;
    }
    for (const child of childNodes(node)) visit(child);
  };
  for (const stmt of bodyOf(fn)) visit(stmt);
  return found;
}

function attachmentBody(file: ParsedFile, expr: AstNode | undefined): AstNode | undefined {
  return resolveAttachment(file, extractFiles, expr)?.fn;
}

function localsIn(fn: AstNode, ctx: PrintCtx): ModelCell[] {
  const locals: ModelCell[] = [];
  if (!ctx.bindings) ctx.bindings = new Set();
  for (const stmt of bodyOf(fn)) {
    if (stmt.type !== 'VariableDeclaration') continue;
    for (const item of Array.isArray(stmt.declarations) ? stmt.declarations : []) {
      for (const name of patternNames(asNode(asNode(item)?.id))) ctx.bindings.add(name);
    }
  }
  for (const stmt of bodyOf(fn)) {
    if (stmt.type !== 'VariableDeclaration') continue;
    for (const item of Array.isArray(stmt.declarations) ? stmt.declarations : []) {
      const decl = asNode(item);
      const names = patternNames(asNode(decl?.id));
      if (names.length === 0) continue;
      const init = asNode(decl?.init);
      if (init?.type === 'AwaitExpression') continue;
      if (init && FUNCTION_TYPES.has(init.type)) continue;
      const printed = names.length === 1 && identName(asNode(decl?.id)) ? literalInit(init, ctx) : '0';
      for (const name of names) locals.push({ name, init: printed });
    }
  }
  return locals;
}

function cloneCtx(ctx: PrintCtx): PrintCtx {
  const next: PrintCtx = {
    ...ctx,
    bindings: new Set(ctx.bindings ?? [])
  };
  if (ctx.functions) next.functions = new Set(ctx.functions);
  if (ctx.fetchNames) next.fetchNames = new Set(ctx.fetchNames);
  if (ctx.calling) next.calling = new Set(ctx.calling);
  if (ctx.thisFields) next.thisFields = new Set(ctx.thisFields);
  return next;
}

function bindParams(ctx: PrintCtx, fn: AstNode | undefined): void {
  if (!fn) return;
  if (!ctx.bindings) ctx.bindings = new Set();
  for (const param of Array.isArray(fn.params) ? fn.params : []) {
    for (const name of patternNames(asNode(param))) ctx.bindings.add(name);
  }
}

function seedDeclared(ctx: PrintCtx, program: AstNode, extra: Iterable<string> = []): void {
  if (!ctx.bindings) ctx.bindings = new Set();
  const bindings = ctx.bindings;
  for (const name of extra) bindings.add(name);
  for (const name of ctx.stores) bindings.add(name);
  const take = (node: AstNode | undefined): void => {
    if (!node || node.type !== 'VariableDeclaration') return;
    for (const item of Array.isArray(node.declarations) ? node.declarations : []) {
      for (const name of patternNames(asNode(asNode(item)?.id))) bindings.add(name);
    }
  };
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    if (node.type === 'ExportNamedDeclaration') take(asNode(node.declaration));
    else take(node);
  }
  for (const item of namedFunctions(program)) bindings.add(item.name);
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const init = asNode(node.init);
    if (init?.type !== 'CallExpression' || identName(asNode(init.callee)) !== '$props') return;
    for (const name of patternNames(asNode(node.id))) bindings.add(name);
  });
}

function paramBinds(fn: AstNode, ctx: PrintCtx): string[] {
  const lines: string[] = [];
  if (!ctx.bindings) ctx.bindings = new Set();
  for (const param of Array.isArray(fn.params) ? fn.params : []) {
    for (const name of patternNames(asNode(param))) {
      ctx.bindings.add(name);
      lines.push(`const ${name} = ${ctx.editValue};`);
    }
  }
  return lines;
}

function scopedPrint(fn: AstNode, ctx: PrintCtx): { ctx: PrintCtx; binds: string[] } {
  const next = cloneCtx(ctx);
  return { ctx: next, binds: paramBinds(fn, next) };
}

function paramCells(fn: AstNode | undefined, init = '1'): ModelCell[] {
  if (!fn) return [];
  const cells: ModelCell[] = [];
  for (const param of Array.isArray(fn.params) ? fn.params : []) {
    for (const name of patternNames(asNode(param))) cells.push({ name, init });
  }
  return cells;
}

function enclosingFunctions(scope: AstNode, target: AstNode): AstNode[] {
  const stack: AstNode[] = [];
  let found: AstNode[] | undefined;
  const visit = (node: AstNode): void => {
    if (found) return;
    const isFn = FUNCTION_TYPES.has(node.type) && node !== scope;
    if (isFn) stack.push(node);
    if (node === target) {
      found = isFn ? stack.slice(0, -1) : [...stack];
      return;
    }
    for (const child of childNodes(node)) visit(child);
    if (isFn) stack.pop();
  };
  visit(scope);
  return found ?? [];
}

function enclosingCells(scope: AstNode, target: AstNode, ctx: PrintCtx): ModelCell[] {
  const cells: ModelCell[] = [];
  for (const owner of enclosingFunctions(scope, target)) {
    cells.push(...paramCells(owner), ...localsIn(owner, ctx));
  }
  return uniqueCells(cells);
}

function uniqueActions(actions: ActionIr[]): ActionIr[] {
  const seen = new Set<string>();
  const out: ActionIr[] = [];
  for (const item of actions) {
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    out.push(item);
  }
  return out;
}

function invokeCallback(fn: AstNode): AstNode {
  return {
    type: 'ExpressionStatement',
    start: 0,
    end: 0,
    expression: {
      type: 'CallExpression',
      start: 0,
      end: 0,
      callee: {
        type: 'ArrowFunctionExpression',
        start: 0,
        end: 0,
        params: [],
        body: { type: 'BlockStatement', start: 0, end: 0, body: bodyOf(fn) },
        expression: false
      },
      arguments: []
    }
  };
}

function rejectOnly(fn: AstNode, hostCells: Map<string, string> | undefined): AstNode {
  if (hostCells && !hostCells.has('host_response_ok')) hostCells.set('host_response_ok', 'true');
  return {
    type: 'IfStatement',
    start: 0,
    end: 0,
    test: {
      type: 'UnaryExpression',
      start: 0,
      end: 0,
      operator: '!',
      prefix: true,
      argument: { type: 'Identifier', name: 'host_response_ok', start: 0, end: 0 }
    },
    consequent: { type: 'BlockStatement', start: 0, end: 0, body: [invokeCallback(fn)] }
  };
}

function inlineLocalCalls(stmts: AstNode[], program: AstNode, seen = new Set<AstNode>()): AstNode[] {
  const out: AstNode[] = [];
  for (const stmt of stmts) {
    const expr = stmt.type === 'ExpressionStatement' ? asNode(stmt.expression) : undefined;
    const call =
      expr?.type === 'CallExpression'
        ? expr
        : expr?.type === 'ChainExpression' && asNode(expr.expression)?.type === 'CallExpression'
          ? asNode(expr.expression)
          : undefined;
    const callee = asNode(call?.callee);
    const local = identName(callee) ? functionFromArg(program, callee) : undefined;
    if (local && !seen.has(local) && seen.size < 6 && !hasAsyncWork(local, program)) {
      seen.add(local);
      const body = inlineLocalCalls(bodyOf(local), program, seen);
      out.push({
        type: 'ExpressionStatement',
        start: 0,
        end: 0,
        expression: {
          type: 'CallExpression',
          start: 0,
          end: 0,
          callee: {
            type: 'ArrowFunctionExpression',
            start: 0,
            end: 0,
            params: Array.isArray(local.params) ? local.params : [],
            body: { type: 'BlockStatement', start: 0, end: 0, body },
            expression: false
          },
          arguments: Array.isArray(call?.arguments) ? call.arguments : []
        }
      });
      continue;
    }
    out.push(stmt);
  }
  return out;
}

function propCells(program: AstNode, ctx: PrintCtx): ModelCell[] {
  seedDeclared(ctx, program);
  const cells: ModelCell[] = [];
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const init = asNode(node.init);
    if (init?.type !== 'CallExpression' || identName(asNode(init.callee)) !== '$props') return;
    const id = asNode(node.id);
    if (id?.type !== 'ObjectPattern') return;
    for (const item of Array.isArray(id.properties) ? id.properties : []) {
      const prop = asNode(item);
      if (!prop || prop.type === 'RestElement') continue;
      const value = asNode(prop.value);
      if (value?.type === 'AssignmentPattern') {
        const name = identName(asNode(value.left));
        if (name) cells.push({ name, init: literalInit(asNode(value.right), ctx) });
      } else {
        const name = identName(value);
        if (name) cells.push({ name, init: '0' });
      }
    }
  });
  return cells;
}

function unwrapStateInit(init: AstNode | undefined): AstNode | undefined {
  if (!init) return undefined;
  if (init.type === 'CallExpression') {
    const name = calleeName(asNode(init.callee));
    if (name === '$state' || name === '$state.raw') {
      return asNode(Array.isArray(init.arguments) ? init.arguments[0] : undefined);
    }
  }
  return init;
}

function lookupRawInit(program: AstNode | undefined, name: string): AstNode | undefined {
  if (!program) return undefined;
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    const declaration =
      node?.type === 'VariableDeclaration' ? node : node?.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : undefined;
    if (!declaration || declaration.type !== 'VariableDeclaration') continue;
    for (const item of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
      const decl = asNode(item);
      if (identName(asNode(decl?.id)) === name) return asNode(decl?.init);
    }
  }
  return undefined;
}

type PatternSource = { node: AstNode; program?: AstNode | undefined; file?: ParsedFile | undefined };

function resolvePatternSource(
  init: AstNode | undefined,
  program: AstNode | undefined,
  file?: ParsedFile,
  files?: ParsedFile[],
  seen = new Set<string>()
): PatternSource | undefined {
  const source = unwrapStateInit(init);
  if (!source) return undefined;
  if (source.type === 'ObjectExpression' || source.type === 'ArrayExpression' || source.type === 'Literal') {
    return { node: source, program, file };
  }
  const name = identName(source);
  const key = `${file?.abs ?? ''}:${name ?? ''}`;
  if (!name || !program || seen.has(key)) return undefined;
  seen.add(key);
  const local = lookupRawInit(program, name);
  if (local) return resolvePatternSource(local, program, file, files, seen);
  if (!file || !files) return undefined;
  const binding = importBindings(program).find((item) => item.local === name);
  if (!binding) return undefined;
  const target = resolveImportFile(file.abs, binding.source, files);
  if (!target) return undefined;
  for (const targetProgram of target.programs) {
    const exported = binding.kind === 'default' ? exportedInit(targetProgram, 'default') : exportedInit(targetProgram, binding.imported);
    if (!exported) continue;
    return resolvePatternSource(exported, targetProgram, target, files, seen);
  }
  return undefined;
}

function sourceInit(source: AstNode | undefined, ctx: PrintCtx): string {
  if (!source) return '0';
  if (source.type === 'ObjectExpression' || source.type === 'ArrayExpression') return literalInit(source, ctx);
  if (source.type === 'Literal' || source.type === 'UnaryExpression') return literalInit(source, ctx);
  return '0';
}

function restSource(id: AstNode, source: AstNode | undefined): AstNode | undefined {
  if (source?.type === 'ArrayExpression' || source?.type === 'ObjectExpression') return source;
  return { type: 'ArrayExpression', elements: [], start: id.start, end: id.end };
}

function patternCells(
  id: AstNode | undefined,
  source: AstNode | undefined,
  ctx: PrintCtx,
  program?: AstNode,
  file?: ParsedFile,
  files?: ParsedFile[]
): ModelCell[] {
  if (!id) return [];
  const pack = resolvePatternSource(source, program, file, files) ?? (source ? { node: source, program, file } : undefined);
  const resolved = pack?.node;
  const ownerProgram = pack?.program ?? program;
  const ownerFile = pack?.file ?? file;
  if (id.type === 'AssignmentPattern') {
    return patternCells(asNode(id.left), resolved ?? asNode(id.right), ctx, ownerProgram, ownerFile, files);
  }
  if (id.type === 'Identifier') {
    const name = identName(id);
    return name ? [{ name, init: sourceInit(resolved, ctx) }] : [];
  }
  if (id.type === 'RestElement') {
    return patternCells(asNode(id.argument), restSource(id, resolved), ctx, ownerProgram, ownerFile, files);
  }
  if (id.type === 'ObjectPattern') {
    const cells: ModelCell[] = [];
    const taken = new Set<string>();
    for (const item of Array.isArray(id.properties) ? id.properties : []) {
      const prop = asNode(item);
      if (!prop) continue;
      if (prop.type === 'RestElement') {
        const properties =
          resolved?.type === 'ObjectExpression' && Array.isArray(resolved.properties)
            ? resolved.properties.filter((entry) => {
                const key = objectKey(asNode(asNode(entry)?.key));
                return !key || !taken.has(key);
              })
            : [];
        cells.push(
          ...patternCells(
            prop,
            { type: 'ObjectExpression', properties, start: prop.start, end: prop.end },
            ctx,
            ownerProgram,
            ownerFile,
            files
          )
        );
        continue;
      }
      const key = objectKey(asNode(prop.key));
      if (key) taken.add(key);
      const next = key ? objectPropNode(resolved, key) : undefined;
      cells.push(...patternCells(asNode(prop.value), next, ctx, ownerProgram, ownerFile, files));
    }
    return cells;
  }
  if (id.type === 'ArrayPattern') {
    const cells: ModelCell[] = [];
    const elements = Array.isArray(id.elements) ? id.elements : [];
    const values = resolved?.type === 'ArrayExpression' && Array.isArray(resolved.elements) ? resolved.elements : [];
    for (let i = 0; i < elements.length; i += 1) {
      const element = asNode(elements[i]);
      if (element?.type === 'RestElement') {
        cells.push(
          ...patternCells(
            element,
            { type: 'ArrayExpression', elements: values.slice(i), start: element.start, end: element.end },
            ctx,
            ownerProgram,
            ownerFile,
            files
          )
        );
        continue;
      }
      cells.push(...patternCells(element, asNode(values[i]), ctx, ownerProgram, ownerFile, files));
    }
    return cells;
  }
  return patternNames(id).map((name) => ({ name, init: '0' }));
}

function objectKey(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value);
  return undefined;
}

function objectPropNode(source: AstNode | undefined, key: string): AstNode | undefined {
  if (!source || source.type !== 'ObjectExpression') return undefined;
  for (const item of Array.isArray(source.properties) ? source.properties : []) {
    const prop = asNode(item);
    if (!prop || prop.type === 'SpreadElement') continue;
    if (objectKey(asNode(prop.key)) === key) return asNode(prop.value);
  }
  return undefined;
}

function declaratorCells(
  decl: AstNode | undefined,
  ctx: PrintCtx,
  program?: AstNode,
  file?: ParsedFile,
  files?: ParsedFile[]
): ModelCell[] {
  if (!decl) return [];
  const id = asNode(decl.id);
  const init = asNode(decl.init);
  const propsInit = init?.type === 'CallExpression' && identName(asNode(init.callee)) === '$props';
  if (propsInit && id?.type === 'ObjectPattern') return [];
  const ident = identName(id);
  if (ident) {
    if (init && FUNCTION_TYPES.has(init.type)) return [];
    if (propsInit) return [{ name: ident, init: '1' }];
    return [{ name: ident, init: init ? literalInit(init, ctx) : '0' }];
  }
  if (id?.type === 'ObjectPattern' || id?.type === 'ArrayPattern') {
    return patternCells(id, init, ctx, program, file, files);
  }
  return patternNames(id).map((name) => ({ name, init: '0' }));
}

function topLevelCells(program: AstNode, ctx: PrintCtx, file?: ParsedFile, files?: ParsedFile[]): ModelCell[] {
  seedDeclared(ctx, program);
  const cells: ModelCell[] = [];
  const take = (node: AstNode | undefined): void => {
    if (!node || node.type !== 'VariableDeclaration') return;
    for (const item of Array.isArray(node.declarations) ? node.declarations : []) {
      cells.push(...declaratorCells(asNode(item), ctx, program, file, files));
    }
  };
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    if (node.type === 'ExportNamedDeclaration') take(asNode(node.declaration));
    else take(node);
  }
  return uniqueCells([...cells, ...propCells(program, ctx)]);
}

function cleanupCancelsTimer(fn: AstNode | undefined, continuationIsTimer: boolean): boolean {
  if (!fn || !continuationIsTimer) return false;
  let found = false;
  walkAst(fn, (node) => {
    if (node.type !== 'CallExpression') return;
    const name = calleeName(asNode(node.callee));
    if (name && TIMER_CANCEL.has(name)) found = true;
  });
  return found;
}

function continuationOf(
  fn: AstNode,
  program: AstNode,
  seen = new Set<AstNode>()
): { prefix: AstNode[]; resolve: AstNode[]; nodeParam?: string; resolveFn?: AstNode; resolveFns?: AstNode[] } {
  const stmts = bodyOf(fn);
  const nodeParam = identName(asNode(Array.isArray(fn.params) ? fn.params[0] : undefined));
  if (seen.has(fn)) {
    return { prefix: stmts.filter((stmt) => stmt.type !== 'ReturnStatement'), resolve: [], ...(nodeParam ? { nodeParam } : {}) };
  }
  seen.add(fn);
  const awaitIndex = stmts.findIndex((stmt) => containsAwait(stmt));
  if (awaitIndex >= 0) {
    const first = stmts[awaitIndex]!;
    const rest = stmts.slice(awaitIndex + 1);
    const resolve = first.type === 'VariableDeclaration' ? rest : [first, ...rest];
    return {
      prefix: stmts.slice(0, awaitIndex),
      resolve: first.type === 'VariableDeclaration' ? [first, ...rest] : resolve,
      ...(nodeParam ? { nodeParam } : {})
    };
  }
  const localThens = thenCallbacks(fn, program, false);
  const localTimers = timerCallbacks(fn, program, false);
  const localImports = importCallbacks(fn, program, false);
  const followCallees = localThens.length === 0 && localTimers.length === 0 && localImports.length === 0;
  const thens = followCallees ? thenCallbacks(fn, program) : localThens;
  const timers = followCallees ? timerCallbacks(fn, program) : localTimers;
  const imports = followCallees ? importCallbacks(fn, program) : localImports;
  const chain = thens.filter((item) => thenMethod(item, program, fn) === 'then');
  const branched = thens.some((item) => {
    const method = thenMethod(item, program, fn);
    return method === 'catch' || method === 'finally';
  });
  const written = (items: AstNode[]) => items.filter((item) => bodyOf(item).length > 0);
  const chained = !branched && written(chain).length > 0 ? written(chain).map((item) => invokeCallback(item)) : [];
  const blocked = written([...thens, ...imports]).filter((item) => asNode(item.body)?.type === 'BlockStatement');
  let callback = blocked.at(-1) ?? written(thens).at(-1) ?? written(imports).at(-1) ?? timers.at(-1);
  if (chained.length === 0 && written(thens).length === 0 && callback && bodyOf(callback).length === 0 && timers.at(-1)) {
    callback = timers.at(-1);
  }
  if (branched) {
    const success = written(chain);
    const rejected = written(thens.filter((item) => thenMethod(item, program, fn) === 'catch'));
    const settled = written(thens.filter((item) => thenMethod(item, program, fn) === 'finally'));
    const resolve = [
      ...success.map((item) => invokeCallback(item)),
      ...rejected.map((item) => rejectOnly(item, undefined)),
      ...settled.map((item) => invokeCallback(item))
    ];
    if (resolve.length > 0) {
      const last = success.at(-1) ?? settled.at(-1) ?? rejected.at(-1);
      return {
        prefix: stmts.filter((stmt) => stmt.type !== 'ReturnStatement'),
        resolve,
        ...(last ? { resolveFn: last } : {}),
        resolveFns: [...success, ...rejected, ...settled],
        ...(nodeParam ? { nodeParam } : {})
      };
    }
  }
  if (chained.length > 0) {
    const last = chain.at(-1);
    return {
      prefix: stmts.filter((stmt) => stmt.type !== 'ReturnStatement'),
      resolve: chained,
      ...(last ? { resolveFn: last } : {}),
      resolveFns: chain,
      ...(nodeParam ? { nodeParam } : {})
    };
  }
  if (callback) {
    const caught = thenMethod(callback, program, fn) === 'catch';
    return {
      prefix: stmts.filter((stmt) => stmt.type !== 'ReturnStatement'),
      resolve: caught ? [rejectOnly(callback, undefined)] : bodyOf(callback),
      resolveFn: callback,
      ...(nodeParam ? { nodeParam } : {})
    };
  }
  const helpers = helperAsyncFns(fn, program);
  const ordered = [
    ...helpers.filter((helper) => calledFromOwnBody(fn, helper, program)),
    ...helpers.filter((helper) => !calledFromOwnBody(fn, helper, program))
  ];
  for (const helper of ordered) {
    const nested = continuationOf(helper, program, seen);
    if (nested.resolve.length > 0) {
      const prefix = stmts.filter((stmt) => stmt.type !== 'ReturnStatement');
      return {
        prefix: calledFromOwnBody(fn, helper, program) ? [...prefix, ...nested.prefix] : prefix,
        resolve: nested.resolve,
        ...(nested.resolveFn ? { resolveFn: nested.resolveFn } : {}),
        ...(nodeParam ? { nodeParam } : nested.nodeParam ? { nodeParam: nested.nodeParam } : {})
      };
    }
  }
  return { prefix: stmts.filter((stmt) => stmt.type !== 'ReturnStatement'), resolve: [], ...(nodeParam ? { nodeParam } : {}) };
}

function uniqueCells(cells: ModelCell[]): ModelCell[] {
  const seen = new Set<string>();
  const out: ModelCell[] = [];
  for (const cell of cells) {
    if (seen.has(cell.name)) continue;
    seen.add(cell.name);
    out.push(cell);
  }
  return out;
}

const RESERVED = new Set([
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'new',
  'null',
  'return',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'let',
  'static'
]);

function ident(name: string, fallback: string): string {
  const cleaned = name.replace(/[^\w$]/g, '_');
  if (!cleaned || /^\d/.test(cleaned)) return fallback;
  if (RESERVED.has(cleaned)) return `${cleaned}Action`;
  return cleaned;
}

function nearbyOptOut(file: ParsedFile, node: AstNode): boolean {
  const from = Math.max(0, node.start - file.astOffset - 240);
  const to = Math.min(file.source.length, node.end - file.astOffset + 80);
  return LAST_WRITE_WINS.test(file.source.slice(from, to));
}

function collectStateNames(program: AstNode): Set<string> {
  const names = new Set<string>();
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const initName = runeName(asNode(node.init));
    if (initName === '$state' || initName === '$state.raw') {
      for (const name of patternNames(asNode(node.id))) names.add(name);
    }
  });
  return names;
}

function storesOf(file: ParsedFile, files: ParsedFile[], cells: CellIr[]): Set<string> {
  const stores = new Set(file.programs.flatMap((item) => [...collectStoreNames(item)]));
  for (const scope of file.programs) {
    for (const binding of importBindings(scope)) {
      if (isExternalSource(binding.source) && !libRelPath(binding.source)) continue;
      const target = resolveImportFile(file.abs, binding.source, files);
      if (!target) continue;
      for (const cell of cells) {
        if (cell.file !== target.file || cell.kind !== 'store') continue;
        if (binding.local === cell.name || binding.imported === cell.name) stores.add(binding.local);
      }
    }
  }
  return stores;
}

function collectStoreNames(program: AstNode): Set<string> {
  const names = new Set<string>();
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const init = asNode(node.init);
    const call = init?.type === 'CallExpression' ? calleeName(asNode(init.callee)) : undefined;
    if (call === 'writable' || call === 'readable' || call?.endsWith('.writable')) {
      for (const name of patternNames(asNode(node.id))) names.add(name);
    }
  });
  return names;
}

function collectContextNames(program: AstNode): Set<string> {
  const names = new Set<string>();
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const init = asNode(node.init);
    if (init?.type !== 'CallExpression' || calleeName(asNode(init.callee)) !== 'getContext') return;
    for (const name of patternNames(asNode(node.id))) names.add(name);
  });
  walkAst(program, (node) => {
    if (node.type !== 'CallExpression' || calleeName(asNode(node.callee)) !== 'setContext') return;
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    const value = asNode(args[1]);
    if (value?.type === 'Identifier' && typeof value.name === 'string') names.add(value.name);
  });
  return names;
}

function writesName(node: AstNode | undefined, name: string, scope?: AstNode, seen = new Set<AstNode>()): boolean {
  if (!node) return false;
  let found = false;
  const hits = (target: AstNode | undefined): boolean => {
    if (identName(target) === name) return true;
    if (target?.type === 'MemberExpression' && identName(asNode(target.object)) === name) return true;
    return (
      target?.type === 'MemberExpression' &&
      asNode(target.object)?.type === 'ThisExpression' &&
      identName(asNode(target.property)) === name
    );
  };
  walkAst(node, (part) => {
    if (part.type === 'AssignmentExpression' && hits(asNode(part.left))) found = true;
    if (part.type === 'UpdateExpression' && hits(asNode(part.argument))) found = true;
    if (part.type === 'CallExpression') {
      const callee = asNode(part.callee);
      if (callee?.type === 'MemberExpression' && identName(asNode(callee.object)) === name) {
        const method = identName(asNode(callee.property));
        if (method === 'set' || method === 'update') found = true;
      }
      if (scope && identName(callee)) {
        const local = functionFromArg(scope, callee);
        if (local && !seen.has(local)) {
          seen.add(local);
          if (writesName(local, name, scope, seen)) found = true;
        }
      }
    }
  });
  return found;
}

function isLoadFile(file: ParsedFile): boolean {
  const base = file.file.split(/[\\/]/).pop() ?? file.file;
  return /^(?:\+(?:page|layout)(?:\.server)?)\.[cm]?[jt]s$/.test(base);
}

function loadFunctions(program: AstNode): AstNode[] {
  const found: AstNode[] = [];
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    if (node.type === 'ExportNamedDeclaration') {
      const decl = asNode(node.declaration);
      if (decl?.type === 'FunctionDeclaration' && identName(asNode(decl.id)) === 'load') found.push(decl);
      if (decl?.type === 'VariableDeclaration') {
        for (const item of Array.isArray(decl.declarations) ? decl.declarations : []) {
          const declarator = asNode(item);
          if (identName(asNode(declarator?.id)) === 'load') {
            const init = asNode(declarator?.init);
            if (init && FUNCTION_TYPES.has(init.type)) found.push(init);
          }
        }
      }
    }
  }
  return found;
}

function moduleMutable(program: AstNode, ctx: PrintCtx, file?: ParsedFile, files?: ParsedFile[]): ModelCell[] {
  seedDeclared(ctx, program);
  const cells: ModelCell[] = [];
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node) continue;
    const declaration =
      node.type === 'VariableDeclaration' ? node : node.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : undefined;
    if (!declaration || declaration.type !== 'VariableDeclaration') continue;
    if (declaration.kind !== 'let' && declaration.kind !== 'var') continue;
    for (const item of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
      for (const cell of declaratorCells(asNode(item), ctx, program, file, files)) {
        cells.push({ name: cell.name, init: cell.init === 'undefined' ? '0' : cell.init });
      }
    }
  }
  return cells;
}

function findNavigateSites(files: ParsedFile[]): Array<{ file: string; line: number }> {
  const sites: Array<{ file: string; line: number }> = [];
  for (const file of files) {
    for (const program of file.programs) {
      const gotos = importedLocals(program, '$app/navigation', 'goto');
      gotos.add('goto');
      walkAst(program, (node) => {
        if (node.type !== 'CallExpression') return;
        const name = calleeName(asNode(node.callee));
        if (name && (gotos.has(name) || name === 'invalidate' || name === 'invalidateAll')) {
          sites.push({ file: file.file, line: lineOf(file, node) });
        }
      });
    }
  }
  return sites;
}

function componentId(file: string): string {
  return file.replace(/[^\w]+/g, '_');
}

function cellId(file: string, name: string): string {
  return `${file}#${name}`;
}

function printCtx(
  bounds: Bounds,
  stores: Set<string>,
  nodeParam?: string,
  abortFlag?: string,
  imports?: Map<string, string>,
  hostCells?: Map<string, string>
): PrintCtx {
  return {
    awaitValue: '"fromFetch"',
    jsonValue: '{ content: [{ text: "fromFetch" }] }',
    fetchNames: new Set<string>(),
    editValue: '"edited"',
    maxGen: bounds.maxGen,
    stores,
    ...(nodeParam ? { nodeParam } : {}),
    ...(abortFlag ? { abortFlag } : {}),
    ...(imports ? { imports } : {}),
    ...(hostCells ? { hostCells } : {}),
    bindings: new Set<string>(),
    inits: new Map<string, string>()
  };
}

function importedModelCells(file: ParsedFile, files: ParsedFile[], scope: AstNode, cells: CellIr[]): ModelCell[] {
  const imported: ModelCell[] = [];
  for (const binding of importBindings(scope)) {
    if (isExternalSource(binding.source) && !libRelPath(binding.source)) continue;
    const target = resolveImportFile(file.abs, binding.source, files);
    if (!target) continue;
    for (const cell of cells) {
      if (cell.file !== target.file) continue;
      if (binding.local !== cell.name && binding.imported !== cell.name) continue;
      imported.push({ name: binding.local, init: safeImportedInit(cell.init) });
    }
  }
  return imported;
}

function missingStoreCells(
  stores: Set<string>,
  existing: ModelCell[],
  imports: Map<string, string> | undefined,
  cells: CellIr[]
): ModelCell[] {
  const have = new Set(existing.map((cell) => cell.name));
  const extra: ModelCell[] = [];
  for (const name of stores) {
    if (have.has(name)) continue;
    const imported = imports?.get(name);
    const stored = cells.find((cell) => cell.kind === 'store' && cell.name === name);
    const raw =
      imported && imported !== '0' ? imported : stored?.init && stored.init !== 'undefined' ? stored.init : '0';
    extra.push({ name, init: safeImportedInit(raw) });
    have.add(name);
  }
  return extra;
}

function bindNames(ctx: PrintCtx, cells: ModelCell[], scope?: AstNode): void {
  if (!ctx.bindings) ctx.bindings = new Set();
  if (!ctx.inits) ctx.inits = new Map();
  for (const cell of cells) {
    ctx.bindings.add(cell.name);
    ctx.inits.set(cell.name, cell.init);
  }
  for (const name of ctx.stores) ctx.bindings.add(name);
  if (!scope) return;
  for (const item of namedFunctions(scope)) ctx.bindings.add(item.name);
  if (!ctx.functions) ctx.functions = new Set();
  walkAst(scope, (node) => {
    if (node.type !== 'FunctionDeclaration') return;
    const name = identName(asNode(node.id));
    if (!name) return;
    ctx.bindings?.add(name);
    if (node.async || hasAsyncWork(node, scope)) return;
    ctx.functions?.add(name);
  });
  for (const [name, fn] of functionIndex(scope)) {
    ctx.bindings.add(name);
    if (fn.async || hasAsyncWork(fn, scope)) continue;
    ctx.functions.add(name);
  }
}

function sealFunctionInits(cells: ModelCell[], scope: AstNode): ModelCell[] {
  const declared = new Set(cells.map((cell) => cell.name));
  return cells.map((cell) => {
    if (!/^[A-Za-z_$][\w$]*$/.test(cell.init)) return cell;
    if (declared.has(cell.init) || !functionIndex(scope).has(cell.init)) return cell;
    return { ...cell, init: '0' };
  });
}

function withReferencedFunctions(cells: ModelCell[], scope: AstNode, ctx: PrintCtx): ModelCell[] {
  return sealFunctionInits(uniqueCells([...cells, ...referencedFunctionCells(cells, scope, ctx)]), scope);
}

function initFunctionNames(init: string): string[] {
  if (/^[A-Za-z_$][\w$]*$/.test(init)) return [init];
  const names: string[] = [];
  const skip = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
  for (const match of init.matchAll(/(?:^|[^.\w$])([A-Za-z_$][\w$]*)\b/g)) {
    const name = match[1]!;
    if (!skip.has(name)) names.push(name);
  }
  return names;
}

function referencedFunctionCells(cells: ModelCell[], scope: AstNode, ctx: PrintCtx): ModelCell[] {
  const extra: ModelCell[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    for (const raw of initFunctionNames(cell.init)) {
      const name = canonicalFunctionName(scope, raw);
      if (seen.has(name)) continue;
      const fn = functionFromArg(scope, { type: 'Identifier', name, start: 0, end: 0 });
      if (!fn || fn.async || hasAsyncWork(fn, scope)) continue;
      seen.add(name);
      extra.push({
        name,
        init: printFunctionCell(fn.type === 'FunctionDeclaration' ? fn : { ...fn, id: { type: 'Identifier', name } }, ctx)
      });
      extra.push(...calledFunctionCells([fn], scope, ctx, seen));
    }
  }
  return extra;
}

function calledFunctionCells(
  nodes: AstNode[],
  scope: AstNode,
  ctx: PrintCtx,
  seen = new Set<string>()
): ModelCell[] {
  const cells: ModelCell[] = [];
  for (const node of nodes) {
    walkAst(node, (part) => {
      if (part.type !== 'CallExpression') return;
      const raw = identName(asNode(part.callee));
      if (!raw) return;
      const name = canonicalFunctionName(scope, raw);
      if (seen.has(name)) return;
      const fn = functionFromArg(scope, asNode(part.callee));
      if (!fn || fn.async || hasAsyncWork(fn, scope) || seen.has(name)) return;
      seen.add(name);
      cells.push({ name, init: printFunctionCell(fn.type === 'FunctionDeclaration' ? fn : { ...fn, id: { type: 'Identifier', name } }, ctx) });
      cells.push(...calledFunctionCells([fn], scope, ctx, seen));
    });
  }
  return cells;
}

function printFunctionCell(fn: AstNode, ctx: PrintCtx): string {
  const name = identName(asNode(fn.id));
  const printed = printExpr(fn.type === 'FunctionDeclaration' ? { ...fn, type: 'FunctionExpression' } : fn, {
    ...ctx,
    calling: new Set([...(ctx.calling ?? []), ...(name ? [name] : [])])
  });
  return printed;
}

function importedMutable(file: ParsedFile, files: ParsedFile[], program: AstNode, ctx: PrintCtx): ModelCell[] {
  const cells: ModelCell[] = [];
  for (const binding of importBindings(program)) {
    if (!binding.source.startsWith('.')) continue;
    const target = resolveLocalFile(file.abs, binding.source, files);
    for (const targetProgram of target?.programs ?? []) {
      for (const cell of moduleMutable(targetProgram, ctx, target, files)) {
        if (cell.name !== binding.imported && cell.name !== binding.local) continue;
        cells.push({ name: binding.local, init: safeImportedInit(cell.init) });
      }
    }
  }
  return cells;
}

function exportedInit(program: AstNode, name: string): AstNode | undefined {
  const localInit = (local: string): AstNode | undefined => {
    for (const stmt of Array.isArray(program.body) ? program.body : []) {
      const node = asNode(stmt);
      if (!node) continue;
      const decl = node.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : node.type === 'VariableDeclaration' ? node : undefined;
      if (!decl || decl.type !== 'VariableDeclaration') continue;
      for (const item of Array.isArray(decl.declarations) ? decl.declarations : []) {
        const part = asNode(item);
        if (identName(asNode(part?.id)) === local) return asNode(part?.init);
      }
    }
    return undefined;
  };
  if (name !== 'default') return localInit(name);
  for (const stmt of Array.isArray(program.body) ? program.body : []) {
    const node = asNode(stmt);
    if (!node || node.type !== 'ExportDefaultDeclaration') continue;
    const decl = asNode(node.declaration);
    if (!decl) continue;
    if (decl.type === 'Identifier') return localInit(String(decl.name));
    return decl;
  }
  return undefined;
}

function sameFileConsts(file: ParsedFile, program: AstNode, ctx: PrintCtx): Map<string, string> {
  const values = new Map<string, string>();
  for (const other of file.programs) {
    if (other === program) continue;
    for (const stmt of Array.isArray(other.body) ? other.body : []) {
      const node = asNode(stmt);
      if (!node) continue;
      const declaration =
        node.type === 'VariableDeclaration' ? node : node.type === 'ExportNamedDeclaration' ? asNode(node.declaration) : undefined;
      if (!declaration || declaration.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
      for (const item of Array.isArray(declaration.declarations) ? declaration.declarations : []) {
        const decl = asNode(item);
        const name = identName(asNode(decl?.id));
        const init = asNode(decl?.init);
        if (name && init) values.set(name, literalInit(init, ctx));
      }
    }
  }
  return values;
}

function importValues(file: ParsedFile, files: ParsedFile[], program: AstNode, ctx: PrintCtx): Map<string, string> {
  const values = sameFileConsts(file, program, ctx);
  for (const binding of importBindings(program)) {
    values.set(binding.local, '0');
    if (!binding.source.startsWith('.') && !libRelPath(binding.source)) continue;
    const target = resolveImportFile(file.abs, binding.source, files);
    let init: AstNode | undefined;
    for (const program of target?.programs ?? []) {
      init = exportedInit(program, binding.imported);
      if (init) break;
    }
    if (init && !FUNCTION_TYPES.has(init.type)) values.set(binding.local, safeImportedInit(literalInit(init, ctx)));
  }
  return values;
}

function withHostCells(cells: ModelCell[], hostCells: Map<string, string>): ModelCell[] {
  const declared = new Set(cells.map((cell) => cell.name));
  return uniqueCells([
    ...[...hostCells].filter(([name]) => !declared.has(name)).map(([name, init]) => ({ name, init })),
    ...cells
  ]);
}

function hostPropInit(prop: string): string {
  if (
    prop === 'bubbles' ||
    prop === 'cancelable' ||
    prop === 'composed' ||
    prop === 'defaultPrevented' ||
    prop === 'isTrusted' ||
    prop === 'ctrlKey' ||
    prop === 'shiftKey' ||
    prop === 'altKey' ||
    prop === 'metaKey' ||
    prop === 'repeat' ||
    prop === 'checked' ||
    prop === 'disabled' ||
    prop === 'hidden' ||
    prop === 'open' ||
    /^is[A-Z]/.test(prop) ||
    /^has[A-Z]/.test(prop)
  ) {
    return 'false';
  }
  if (
    prop === 'key' ||
    prop === 'code' ||
    prop === 'type' ||
    prop === 'data' ||
    prop === 'value' ||
    prop === 'name' ||
    prop === 'id' ||
    prop === 'tagName'
  ) {
    return '""';
  }
  if (prop === 'touches' || prop === 'changedTouches' || prop === 'targetTouches') return '[]';
  if (
    prop === 'target' ||
    prop === 'currentTarget' ||
    prop === 'srcElement' ||
    prop === 'relatedTarget' ||
    prop === 'dataTransfer' ||
    prop === 'clipboardData'
  ) {
    return '{}';
  }
  if (prop === 'length' || prop === 'size' || prop === 'childElementCount') return '1';
  return '0';
}

function callbackParamCells(fn: AstNode, ctx: PrintCtx): { cells: ModelCell[]; binds: string[] } {
  const cells: ModelCell[] = [];
  const binds: string[] = [];
  for (const param of Array.isArray(fn.params) ? fn.params : []) {
    for (const name of patternNames(asNode(param))) {
      const props = new Set<string>();
      const called = new Set<string>();
      let indexed = false;
      walkAst(fn, (node) => {
        if (node.type === 'CallExpression') {
          const callee = asNode(node.callee);
          if (callee?.type === 'MemberExpression' && identName(asNode(callee.object)) === name) {
            const method = identName(asNode(callee.property));
            if (method) called.add(method);
          }
        }
        if (node.type !== 'MemberExpression') return;
        const object = asNode(node.object);
        if (object?.computed && identName(asNode(object.object)) === name) indexed = true;
        const root = object?.type === 'MemberExpression' ? asNode(object.object) : object;
        if (identName(object) !== name && identName(root) !== name) return;
        const prop = node.computed ? undefined : identName(asNode(node.property));
        if (prop) props.add(prop);
      });
      for (const method of called) props.delete(method);
      let arrayReceiver = false;
      walkAst(fn, (node) => {
        if (node.type !== 'CallExpression') return;
        const callee = asNode(node.callee);
        const method = callee?.type === 'MemberExpression' ? identName(asNode(callee.property)) : undefined;
        if (method !== 'forEach' && method !== 'map' && method !== 'filter' && method !== 'reduce' && method !== 'some' && method !== 'every' && method !== 'find') return;
        if (identName(asNode(callee?.type === 'MemberExpression' ? callee.object : undefined)) === name) arrayReceiver = true;
      });
      if (arrayReceiver) {
        walkAst(fn, (node) => {
          if (node.type !== 'CallExpression') return;
          const callee = asNode(node.callee);
          if (callee?.type !== 'MemberExpression' || identName(asNode(callee.object)) !== name) return;
          const callback = asNode(Array.isArray(node.arguments) ? node.arguments[0] : undefined);
          if (!callback || !FUNCTION_TYPES.has(callback.type)) return;
          const param = identName(asNode(Array.isArray(callback.params) ? callback.params[0] : undefined));
          if (!param) return;
          walkAst(callback, (part) => {
            if (part.type !== 'MemberExpression' || part.computed) return;
            if (identName(asNode(part.object)) !== param) return;
            const prop = identName(asNode(part.property));
            if (prop) props.add(prop);
          });
        });
      }
      if (props.size === 0 && !indexed && !arrayReceiver) {
        cells.push({ name, init: '0' });
        binds.push(`  ${name} = 0;`);
        continue;
      }
      const fields = [...props].map((prop) => {
        const host = `host_${name}_${prop}`;
        const init = hostPropInit(prop);
        if (ctx.hostCells && !ctx.hostCells.has(host)) ctx.hostCells.set(host, init);
        return `${prop}: ${ctx.hostCells?.has(host) ? host : init}`;
      });
      const object = fields.length > 0 ? `{ ${fields.join(', ')} }` : '0';
      const init = arrayReceiver || indexed ? `[${object}]` : object;
      cells.push({ name, init });
      binds.push(`  ${name} = ${init};`);
    }
  }
  return { cells, binds };
}

function nestedSteps(
  fn: AstNode,
  scope: AstNode,
  ctx: PrintCtx,
  errors: string[],
  file: string,
  line: number,
  base: string
): { steps: ActionIr[]; cells: ModelCell[] } {
  const skip = new Set<AstNode>([
    ...cleanupFunctions(fn, scope),
    ...thenCallbacks(fn, scope),
    ...timerCallbacks(fn, scope)
  ]);
  const callbacks: AstNode[] = [];
  const seen = new Set<AstNode>();
  const consider = (node: AstNode) => {
    walkAst(node, (part) => {
      if (part.type !== 'CallExpression' && part.type !== 'NewExpression') return;
      const callee = asNode(part.callee);
      const method =
        callee?.type === 'MemberExpression' ? identName(asNode(callee.property)) : identName(callee) ?? calleeName(callee);
      if (method === 'then' || method === 'catch' || method === 'finally' || (method !== undefined && TIMER_START.has(method))) return;
      for (const item of Array.isArray(part.arguments) ? part.arguments : []) {
        const arg = asNode(item);
        if (!arg) continue;
        const callback = FUNCTION_TYPES.has(arg.type) ? arg : functionFromArg(scope, arg) ?? functionFromArg(fn, arg);
        if (!callback || skip.has(callback) || seen.has(callback)) continue;
        seen.add(callback);
        callbacks.push(callback);
      }
    });
  };
  consider(fn);
  for (const helper of helperAsyncFns(fn, scope)) consider(helper);
  const steps: ActionIr[] = [];
  const cells: ModelCell[] = [];
  let index = 0;
  for (const callback of callbacks) {
    const stepCtx = cloneCtx(ctx);
    bindParams(stepCtx, callback);
    const printed = safePrint(bodyOf(callback), stepCtx, errors, file, line, `${base}Step`);
    if (!printed.some((lineText) => lineText.includes('='))) continue;
    const bound = callbackParamCells(callback, ctx);
    cells.push(...bound.cells);
    index += 1;
    steps.push(action(`${base}Step${index}`, [...bound.binds, ...printed]));
  }
  return { steps, cells };
}

function usesAbort(nodes: Array<AstNode | undefined>): boolean {
  let found = false;
  for (const node of nodes) {
    if (!node) continue;
    walkAst(node, (part) => {
      if (part.type === 'CallExpression') {
        const name = calleeName(asNode(part.callee));
        if (name === 'abort' || name?.endsWith('.abort')) found = true;
      }
      if (part.type === 'MemberExpression' && identName(asNode(part.property)) === 'aborted') found = true;
    });
  }
  return found;
}

function abortCell(name: string): ModelCell {
  return { name, init: 'false' };
}

function markFetchParams(fn: AstNode | undefined, ctx: PrintCtx, owner?: AstNode, scope?: AstNode): PrintCtx {
  if (!fn || !ctx.fetchNames) return ctx;
  const fromFetch = owner && scope ? thenCallbacks(owner, scope).includes(fn) && fetchThen(owner, scope, fn) : true;
  if (!fromFetch) return ctx;
  for (const param of Array.isArray(fn.params) ? fn.params : []) {
    for (const name of patternNames(asNode(param))) ctx.fetchNames.add(name);
  }
  return ctx;
}

function fetchThen(owner: AstNode, scope: AstNode, callback: AstNode, seen = new Set<AstNode>()): boolean {
  if (seen.has(owner)) return false;
  seen.add(owner);
  let found = false;
  walkAst(owner, (node) => {
    if (found || node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    const isThen =
      (callee?.type === 'MemberExpression' && identName(asNode(callee.property)) === 'then') ||
      calleeName(callee) === 'then';
    if (!isThen) return;
    const arg = asNode(Array.isArray(node.arguments) ? node.arguments[0] : undefined);
    if (arg !== callback) return;
    const source = asNode(callee?.type === 'MemberExpression' ? callee.object : undefined);
    const sourceCall = source?.type === 'CallExpression' ? source : undefined;
    const name = sourceCall ? calleeName(asNode(sourceCall.callee)) : undefined;
    if (name === 'fetch' || name?.endsWith('.fetch')) found = true;
    if (source?.type === 'AwaitExpression') {
      const awaited = asNode(source.argument);
      const awaitedName = awaited?.type === 'CallExpression' ? calleeName(asNode(awaited.callee)) : undefined;
      if (awaitedName === 'fetch' || awaitedName?.endsWith('.fetch')) found = true;
    }
  });
  if (found) return true;
  for (const callee of calleesOf(owner, scope)) {
    if (fetchThen(callee, scope, callback, seen)) return true;
  }
  return false;
}

function abortName(cells: ModelCell[]): string {
  const used = new Set(cells.map((cell) => cell.name));
  if (!used.has('aborted')) return 'aborted';
  let name = 'obs_aborted';
  while (used.has(name)) name = `_${name}`;
  return name;
}

function safePrint(stmts: AstNode[], ctx: PrintCtx, errors: string[], file: string, line: number, label: string): string[] {
  try {
    return printStmts(stmts, 1, ctx);
  } catch (error) {
    errors.push(`${file}:${line}: ${label}: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

function action(name: string, body: string[], reinit: ModelCell[] = [], cancelInflight = false): ActionIr {
  return { name, body, reinit, cancelInflight };
}

type CrossEdit = {
  parent: ParsedFile;
  child: ParsedFile;
  prop: string;
  cells: string[];
  line: number;
  callback: AstNode;
};

function collectCrossFileEdits(files: ParsedFile[]): CrossEdit[] {
  const edits: CrossEdit[] = [];
  for (const parent of files) {
    if (!parent.template) continue;
    const imports = parent.programs.flatMap((program) => importBindings(program));
    const parentStates = new Set(parent.programs.flatMap((program) => [...collectStateNames(program), ...collectStoreNames(program)]));
    walkAst(parent.template, (node) => {
      if (node.type !== 'Component' && node.type !== 'InlineComponent') return;
      const name = typeof node.name === 'string' ? node.name : undefined;
      if (!name) return;
      const binding = imports.find((item) => item.local === name);
      if (!binding) return;
      const child = resolveLocalFile(parent.abs, binding.source, files);
      if (!child) return;
      for (const item of Array.isArray(node.attributes) ? node.attributes : []) {
        const attr = asNode(item);
        if (!attr || attr.type !== 'Attribute' || typeof attr.name !== 'string') continue;
        const raw = attr.value;
        const values = Array.isArray(raw) ? raw : raw === true || raw === false || raw == null ? [] : [raw];
        let expr: AstNode | undefined;
        for (const part of values) {
          const value = asNode(part);
          if (value?.type === 'ExpressionTag') expr = asNode(value.expression);
          else if (value && FUNCTION_TYPES.has(value.type)) expr = value;
        }
        const fn =
          expr && FUNCTION_TYPES.has(expr.type)
            ? expr
            : expr?.type === 'Identifier'
              ? functionNamedInFile(parent, identName(expr) ?? '')
              : undefined;
        if (!fn) continue;
        const cells = [...parentStates].filter((cell) => writesName(fn, cell));
        if (cells.length === 0) continue;
        edits.push({ parent, child, prop: attr.name, cells, line: lineOf(parent, attr), callback: fn });
      }
    });
  }
  return edits;
}

function childCallsProp(child: ParsedFile, prop: string): { async: boolean; line: number; fn?: AstNode } | undefined {
  for (const program of child.programs) {
    let hit: { async: boolean; line: number; fn?: AstNode } | undefined;
    walkAst(program, (node) => {
      if (hit || node.type !== 'CallExpression') return;
      const callee = asNode(node.callee);
      const name = identName(callee) ?? (callee?.type === 'MemberExpression' ? identName(asNode(callee.property)) : undefined);
      if (name !== prop) return;
      hit = { async: true, line: lineOf(child, node) };
      const fns = namedFunctions(program);
      const owner = fns.find((item) => {
        let calls = false;
        walkAst(item.fn, (part) => {
          if (part === node) calls = true;
        });
        return calls;
      });
      if (owner) hit.fn = owner.fn;
    });
    if (hit) return hit;
  }
  return undefined;
}

export function extractAppModel(files: ParsedFile[], bounds: Bounds = DEFAULT_BOUNDS): AppModel {
  parseLooseCache.clear();
  extractFiles = files;
  extractOwner = undefined;
  analysisOwner = undefined;
  thenCallbackCache = new Map();
  asyncWorkCache = new Map();
  helperAsyncCache = new Map();
  calleeCache = new Map();
  timerCallbackCache = new Map();
  importCallbackCache = new Map();
  const components: ComponentIr[] = [];
  const cells: CellIr[] = [];
  const flows: Flow[] = [];
  const errors: string[] = [];
  const cellMap = new Map<string, CellIr>();
  const ctx0 = printCtx(bounds, new Set());

  const addCell = (file: ParsedFile, name: string, kind: CellKind, init: string): CellIr => {
    const id = cellId(file.file, name);
    const existing = cellMap.get(id);
    if (existing) return existing;
    const cell: CellIr = { id, kind, file: file.file, name, init, writers: [] };
    cellMap.set(id, cell);
    cells.push(cell);
    return cell;
  };

  for (const file of files) {
    components.push({
      id: componentId(file.file),
      file: file.file,
      line: 1,
      mounted: `${componentId(file.file)}_mounted`
    });
    for (const program of file.programs) {
      ctx0.bindings = new Set();
      seedDeclared(ctx0, program);
      walkAst(program, (node) => {
        if (node.type !== 'VariableDeclarator') return;
        const initName = runeName(asNode(node.init));
        if (initName === '$state' || initName === '$state.raw') {
          for (const name of patternNames(asNode(node.id))) {
            addCell(file, name, 'state', literalInit(asNode(node.init), ctx0));
          }
        }
        const call = asNode(node.init)?.type === 'CallExpression' ? calleeName(asNode(asNode(node.init)?.callee)) : undefined;
        if (call === 'writable' || call === 'readable') {
          for (const name of patternNames(asNode(node.id))) addCell(file, name, 'store', literalInit(asNode(node.init), ctx0));
        }
      });
      for (const name of collectContextNames(program)) addCell(file, name, 'context', '0');
    }
  }

  const considerLifecycle = (
    file: ParsedFile,
    site: LifecycleSiteKind,
    node: AstNode,
    fn: AstNode | undefined,
    scope: AstNode,
    stores: Set<string>,
    index: number,
    cells: CellIr[]
  ): void => {
    if (!fn || !hasAsyncWork(fn, scope)) return;
    const split = continuationOf(fn, scope);
    if (split.resolve.length === 0 && !fn.async) return;
    const cleanupFn = fn.async ? undefined : cleanupFunctions(fn, scope)[0];
    const hostCells = new Map<string, string>();
    const owner = extractOwner ?? file;
    const imports = importValues(owner, files, scope, printCtx(bounds, stores));
    const imported = importedModelCells(owner, files, scope, cells);
    const baseCtx = printCtx(bounds, stores, split.nodeParam, undefined, imports, hostCells);
    seedDeclared(baseCtx, scope, imported.map((cell) => cell.name));
    const enclosed = uniqueCells([...enclosingCells(scope, node, baseCtx), ...enclosingCells(scope, fn, baseCtx)]);
    const fileCells = uniqueCells([
      ...topLevelCells(scope, baseCtx, file, files),
      ...imported,
      ...missingStoreCells(stores, [...topLevelCells(scope, baseCtx, file, files), ...imported], imports, cells),
      ...enclosed
    ]);
    bindNames(baseCtx, fileCells, scope);
    const localsGuess = localsIn(fn, baseCtx);
    const aborted = usesAbort([fn, cleanupFn, ...split.resolve])
      ? abortName([...fileCells, ...localsGuess])
      : undefined;
    const ctx = printCtx(bounds, stores, split.nodeParam, aborted, imports, hostCells);
    seedDeclared(ctx, scope, imported.map((cell) => cell.name));
    bindNames(ctx, [...fileCells, ...localsGuess], scope);
    bindParams(ctx, fn);
    for (const owner of enclosingFunctions(scope, fn)) bindParams(ctx, owner);
    if (split.nodeParam) ctx.bindings?.add(split.nodeParam);
    const locals = uniqueCells([...localsIn(fn, ctx), ...enclosingCells(scope, fn, ctx)]);
    bindNames(ctx, locals);
    const calledWrites: AstNode[] = [];
    for (const part of split.resolve) {
      walkAst(part, (item) => {
        if (item.type !== 'CallExpression') return;
        const local = functionFromArg(scope, asNode(item.callee));
        if (local) calledWrites.push(local);
      });
    }
    const writes = writesIn([...split.prefix, ...split.resolve, ...calledWrites], ctx).filter((name) =>
      /^[A-Za-z_$][\w$]*$/.test(name)
    );
    const modelCells = uniqueCells([
      ...fileCells,
      ...paramCells(fn),
      ...locals,
      ...writes.map((name) => ({ name, init: name === 'textContent' ? '""' : '0' })),
      ...(aborted ? [abortCell(aborted)] : [])
    ]);
    const base = ident(
      site === 'attach'
        ? (identName(asNode((node.type === 'Identifier' ? node : undefined))) ??
          functionNameFromAttach(file, node) ??
          'attach')
        : site === 'onmount'
          ? 'onMount'
          : index === 0
            ? 'effect'
            : `effect${index + 1}`,
      site
    );
    const line = lineOf(file, node);
    const before = errors.length;
    const prefixPrint = safePrint(
      inlineLocalCalls(split.prefix, scope).filter(
        (stmt) =>
          !isAsyncKickoff(stmt) &&
          !callsAsyncHelper(stmt, scope) &&
          stmt.type !== 'VariableDeclaration' &&
          !assignsLoadHandler(stmt)
      ),
      ctx,
      errors,
      file.file,
      line,
      base
    );
    const startBody = prefixPrint;
    const cleanupBody = cleanupFn
      ? safePrint(inlineLocalCalls(bodyOf(cleanupFn), scope), ctx, errors, file.file, line, `${base}Cleanup`)
      : [];
    const thenCtx = cloneCtx(ctx);
    thenCtx.editValue = ctx.awaitValue;
    const resolveStmts = fn.async
      ? split.resolve.filter((stmt) => {
          const argument = asNode(stmt.argument);
          return !(stmt.type === 'ReturnStatement' && argument && FUNCTION_TYPES.has(argument.type));
        })
      : split.resolve;
    const resolveBody = [
      ...(split.resolveFns ?? (split.resolveFn ? [split.resolveFn] : [])).flatMap((item) => paramBinds(item, thenCtx)),
      ...safePrint(resolveStmts, markFetchParams(split.resolveFn, thenCtx, fn, scope), errors, file.file, line, `${base}Then`)
    ];
    if (errors.length > before) return;
    const localTimers = timerCallbacks(fn, scope, false);
    const localThens = thenCallbacks(fn, scope, false);
    const continuationIsTimer =
      localTimers.length === 0 && localThens.length === 0
        ? timerCallbacks(fn, scope).length > 0 && thenCallbacks(fn, scope).length === 0
        : localTimers.length > 0 && localThens.length === 0;
    const nested = nestedSteps(fn, scope, ctx, errors, file.file, line, base);
    if (errors.length > before) return;
    flows.push({
      kind: 'lifecycle-async',
      id: `${file.file}:${lineOf(file, node)}:${site}`,
      component: componentId(file.file),
      file: file.file,
      line: lineOf(file, node),
      site,
      cells: withHostCells(
        withReferencedFunctions(
          uniqueCells([...modelCells, ...nested.cells, ...calledFunctionCells([fn, ...split.resolve, ...(cleanupFn ? [cleanupFn] : [])], scope, ctx)]),
          scope,
          ctx
        ).filter((cell) => cell.name !== base),
        hostCells
      ),
      start: action(base, startBody, locals),
      cleanup: action(`${base}Cleanup`, cleanupBody, [], cleanupCancelsTimer(cleanupFn, continuationIsTimer)),
      resolve: action(`${base}Then`, resolveBody),
      writes,
      steps: nested.steps
    });
  };

  for (const file of files) {
    try {
    extractOwner = file;
    const program = file.programs[0];
    const stores = storesOf(file, files, cells);
    let effectIndex = 0;
    for (const scope of file.programs) {
      const onMounts = importedLocals(scope, 'svelte', 'onMount');
      onMounts.add('onMount');
      walkAst(scope, (node) => {
        if (node.type !== 'CallExpression') return;
        const name = calleeName(asNode(node.callee));
        if (name === '$effect' || name === '$effect.pre') {
          const args = Array.isArray(node.arguments) ? node.arguments : [];
          considerLifecycle(file, 'effect', node, functionFromArg(scope, asNode(args[0])), scope, stores, effectIndex, cells);
          effectIndex += 1;
        }
        if (name && onMounts.has(name)) {
          const args = Array.isArray(node.arguments) ? node.arguments : [];
          considerLifecycle(file, 'onmount', node, functionFromArg(scope, asNode(args[0])), scope, stores, 0, cells);
        }
      });
    }
    extractOwner = file;
    if (file.template && program) {
      walkAst(file.template, (node) => {
        if (node.type !== 'AttachTag') return;
        const expr = asNode(node.expression);
        const resolved = resolveAttachment(file, files, expr);
        const previous: ParsedFile | undefined = extractOwner;
        if (resolved) extractOwner = resolved.file;
        considerLifecycle(file, 'attach', expr ?? node, resolved?.fn, resolved?.program ?? program, stores, 0, cells);
        extractOwner = previous;
      });
    }
    for (const scope of file.programs) {
      const imported = new Set<string>();
      const importedCells: ModelCell[] = [];
      for (const binding of importBindings(scope)) {
        if (isExternalSource(binding.source) && !libRelPath(binding.source)) continue;
        const target = resolveImportFile(file.abs, binding.source, files);
        if (!target) continue;
        for (const cell of cells) {
          if (cell.file !== target.file) continue;
          if (binding.local !== cell.name && binding.imported !== cell.name) continue;
          if (!libRelPath(binding.source)) imported.add(binding.local);
          importedCells.push({ name: binding.local, init: safeImportedInit(cell.init) });
        }
      }
      const names = new Set([
        ...collectStateNames(scope),
        ...collectStoreNames(scope),
        ...collectContextNames(scope),
        ...imported
      ]);
      for (const { name, fn } of namedFunctions(scope)) {
        const split = continuationOf(fn, scope);
        const asyncish =
          Boolean(fn.async) || containsAwait(fn) || thenCallbacks(fn, scope).length > 0 || helperAsyncFns(fn, scope).length > 0;
        if (!asyncish) continue;
        const sliceBounds = writeBounds(bounds);
        const hostCells = new Map<string, string>();
        const imports = importValues(file, files, scope, printCtx(sliceBounds, stores));
        const abortCtx = printCtx(sliceBounds, stores, undefined, undefined, imports, hostCells);
        seedDeclared(abortCtx, scope, importedCells.map((cell) => cell.name));
        const aborted = usesAbort([fn, ...split.resolve]) ? abortName(topLevelCells(scope, abortCtx, file, files)) : undefined;
        const ctx = printCtx(sliceBounds, stores, undefined, aborted, imports, hostCells);
        seedDeclared(ctx, scope, importedCells.map((cell) => cell.name));
        const fileCells = uniqueCells([
          ...topLevelCells(scope, ctx, file, files),
          ...importedCells,
          ...missingStoreCells(stores, [...topLevelCells(scope, ctx, file, files), ...importedCells], imports, cells),
          ...(aborted ? [abortCell(aborted)] : [])
        ]);
        bindNames(ctx, fileCells, scope);
        bindParams(ctx, fn);
        for (const cell of names) {
          if (!writesName(fn, cell, scope) && !writesIn(split.resolve, ctx).includes(cell)) continue;
          const editors: ActionIr[] = [];
          const editorParams: ModelCell[] = [];
          const editorFns: AstNode[] = [];
          for (const other of namedFunctions(scope)) {
            if (other.name === name) continue;
            if (other.fn.async || containsAwait(other.fn)) continue;
            if (!writesName(other.fn, cell, scope)) continue;
            editorFns.push(other.fn);
            editorParams.push(...paramCells(other.fn, ctx.editValue));
            const editorCtx = scopedPrint(other.fn, ctx);
            const body = [
              ...editorCtx.binds,
              ...safePrint(bodyOf(other.fn), editorCtx.ctx, errors, file.file, lineOf(file, other.fn), other.name)
            ];
            editors.push(action(ident(other.name, 'edit'), body));
          }
          editors.push(...templateEditors(file, cell, ctx, errors));
          const childEdits = childEditModel(file, files, cell, fileCells, ctx, errors);
          const uniqueEditors = uniqueActions([
            ...editors.filter((editor) => !childEdits.replaced.has(editor.name)),
            ...childEdits.editors
          ]).filter((editor) => editor.name !== ident(name, 'startAsync'));
          if (uniqueEditors.length === 0) continue;
          const optOut = nearbyOptOut(file, fn);
          const resolveStmts =
            split.resolve.length > 0
              ? split.resolve
              : bodyOf(fn);
          const prefixLocals = localsIn(fn, ctx);
          bindNames(ctx, prefixLocals);
          const line = lineOf(file, fn);
          const before = errors.length;
          const startBody = safePrint(split.prefix, ctx, errors, file.file, line, name);
          const thenCtx = cloneCtx(ctx);
          thenCtx.editValue = ctx.awaitValue;
          const resolveBody = [
            ...(split.resolveFns ?? (split.resolveFn ? [split.resolveFn] : [])).flatMap((item) => paramBinds(item, thenCtx)),
            ...safePrint(resolveStmts, markFetchParams(split.resolveFn, thenCtx, fn, scope), errors, file.file, line, `${name}Resolve`)
          ];
          if (errors.length > before) continue;
          flows.push({
            kind: 'stale-write',
            id: `${file.file}:${line}:${cell}`,
            cell: cellId(file.file, cell),
            cellName: cell,
            file: file.file,
            line,
            cells: withHostCells(
              withReferencedFunctions(
                uniqueCells([
                  ...fileCells,
                  ...importedCells,
                  ...prefixLocals,
                  ...paramCells(fn),
                  ...editorParams,
                  ...childEdits.cells,
                  ...calledFunctionCells([fn, ...split.resolve, ...editorFns], scope, ctx)
                ]),
                scope,
                ctx
              ),
              hostCells
            ),
            start: action(ident(name, 'startAsync'), startBody, prefixLocals),
            resolve: action(`${ident(name, 'startAsync')}Resolve`, resolveBody),
            editors: uniqueEditors,
            optOutLastWriteWins: optOut
          });
        }
        const written = [...names].filter((cell) => writesName(fn, cell, scope) || writesIn(split.resolve, ctx).includes(cell));
        if (written.length >= 2) {
          const line = lineOf(file, fn);
          const before = errors.length;
          bindNames(ctx, localsIn(fn, ctx));
          const startBody = safePrint(split.prefix, ctx, errors, file.file, line, name);
          const resolveBody = safePrint(split.resolve.length > 0 ? split.resolve : bodyOf(fn), ctx, errors, file.file, line, `${name}Resolve`);
          if (errors.length > before) continue;
          const formLocals = localsIn(fn, ctx);
          flows.push({
            kind: 'form-half-apply',
            id: `${file.file}:${line}:form`,
            file: file.file,
            line,
            cells: withHostCells(
              withReferencedFunctions(
                uniqueCells([...fileCells, ...formLocals, ...paramCells(fn), ...calledFunctionCells([fn, ...split.resolve], scope, ctx)]),
                scope,
                ctx
              ),
              hostCells
            ),
            start: action(ident(name, 'save'), startBody, formLocals),
            resolve: action(`${ident(name, 'save')}Resolve`, resolveBody),
            watch: written
          });
        }
      }
    }
    } catch (error) {
      errors.push(
        `${file.file}:1: extract failed: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  for (const file of files) {
    if (!file.abs.endsWith('.svelte') || !file.programs[0]) continue;
    extractOwner = file;
    const stores = storesOf(file, files, cells);
    for (const instance of componentClassInstances(file, files)) {
      if (!templateUsesInstance(file, instance.local)) continue;
      const surface = instance.surface;
      const scope = surface.file.programs[0];
      if (!scope) continue;
      const previous: ParsedFile | undefined = extractOwner;
      extractOwner = surface.file;
      const sliceBounds = writeBounds(bounds);
      const hostCells = new Map<string, string>();
      const ctx = printCtx(sliceBounds, stores, undefined, undefined, undefined, hostCells);
      ctx.thisFields = new Set(surface.fields);
      const classCells = surface.fields.map((name) => ({
        name,
        init: classFieldInit(surface.file, surface.className, name, ctx)
      }));
      for (const cell of classCells) {
        ctx.bindings?.add(cell.name);
        addCell(file, cell.name, 'state', cell.init);
      }
      bindNames(ctx, classCells, scope);
      for (const method of surface.methods) {
        if (!method.async && !containsAwait(method.fn) && thenCallbacks(method.fn, scope).length === 0) continue;
        const split = continuationOf(method.fn, scope);
        for (const cell of surface.cells) {
          if (!writesName(method.fn, cell, scope) && !writesIn(split.resolve, ctx).includes(cell)) continue;
          const editors: ActionIr[] = [];
          const editorParams: ModelCell[] = [];
          for (const other of surface.methods) {
            if (other.name === method.name || other.async || containsAwait(other.fn)) continue;
            if (!writesName(other.fn, cell, scope)) continue;
            editorParams.push(...paramCells(other.fn, ctx.editValue));
            const editorCtx = scopedPrint(other.fn, ctx);
            editorCtx.ctx.thisFields = new Set(surface.fields);
            const body = [
              ...editorCtx.binds,
              ...safePrint(bodyOf(other.fn), editorCtx.ctx, errors, file.file, lineOf(surface.file, other.fn), other.name)
            ];
            editors.push(action(ident(other.name, 'edit'), body));
          }
          if (editors.length === 0) continue;
          const prefixLocals = localsIn(method.fn, ctx);
          bindNames(ctx, prefixLocals);
          bindParams(ctx, method.fn);
          const line = lineOf(surface.file, method.fn);
          const before = errors.length;
          const startBody = safePrint(split.prefix, ctx, errors, file.file, line, method.name);
          const thenCtx = cloneCtx(ctx);
          thenCtx.editValue = ctx.awaitValue;
          thenCtx.thisFields = new Set(surface.fields);
          const resolveStmts = split.resolve.length > 0 ? split.resolve : bodyOf(method.fn);
          const resolveBody = [
            ...(split.resolveFns ?? (split.resolveFn ? [split.resolveFn] : [])).flatMap((item) => paramBinds(item, thenCtx)),
            ...safePrint(resolveStmts, markFetchParams(split.resolveFn, thenCtx, method.fn, scope), errors, file.file, line, `${method.name}Resolve`)
          ];
          if (errors.length > before) continue;
          const resolveGatesEditing =
            surface.fields.includes('editing') && resolveBody.some((line) => /\bediting\b/.test(line));
          const genNames = new Set(
            [...resolveBody.join('\n').matchAll(/\b([A-Za-z_$][\w$]*)\b/g)]
              .map((match) => match[1]!)
              .filter((name) => name === 'gen' || name === 'expandGen' || /Gen$/.test(name))
          );
          const editorBumpsGen = (body: string[]): boolean =>
            body.some((line) =>
              [...genNames].some((name) => {
                const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                return (
                  new RegExp(`\\b${escaped}\\s*=(?!=)`).test(line) ||
                  new RegExp(`\\b${escaped}\\s*\\+=`).test(line) ||
                  new RegExp(`(?:\\+\\+|--)\\s*${escaped}\\b|\\b${escaped}\\s*(?:\\+\\+|--)`).test(line)
                );
              })
            );
          const gatedEditors = resolveGatesEditing
            ? editors.map((editor) =>
                editor.body.some((line) => /^\s*editing\s*=/.test(line)) || editorBumpsGen(editor.body)
                  ? editor
                  : action(
                      editor.name,
                      [`  editing = ${ctx.editValue};`, ...editor.body],
                      editor.reinit,
                      editor.cancelInflight
                    )
              )
            : editors;
          flows.push({
            kind: 'stale-write',
            id: `${file.file}:${line}:${cell}:class`,
            cell: cellId(file.file, cell),
            cellName: cell,
            file: file.file,
            line,
            cells: withHostCells(
              withReferencedFunctions(
                uniqueCells([
                  ...classCells,
                  ...prefixLocals,
                  ...paramCells(method.fn),
                  ...editorParams,
                  ...calledFunctionCells(
                    [method.fn, ...split.resolve, ...surface.methods.filter((item) => !item.async).map((item) => item.fn)],
                    scope,
                    ctx
                  )
                ]),
                scope,
                ctx
              ),
              hostCells
            ),
            start: action(ident(method.name, 'startAsync'), startBody, prefixLocals),
            resolve: action(`${ident(method.name, 'startAsync')}Resolve`, resolveBody),
            editors: uniqueActions(gatedEditors),
            optOutLastWriteWins: nearbyOptOut(surface.file, method.fn)
          });
        }
      }
      extractOwner = previous;
    }
  }

  const crossEdits = collectCrossFileEdits(files);
  for (const edit of crossEdits) {
    const call = childCallsProp(edit.child, edit.prop);
    if (!call?.fn) continue;
    const childScope = edit.child.programs[0];
    if (!childScope || !(call.fn.async || containsAwait(call.fn) || thenCallbacks(call.fn, childScope).length > 0)) continue;
    const stores = storesOf(edit.parent, files, cells);
    const crossHost = new Map<string, string>();
    const ctx = printCtx(
      writeBounds(bounds),
      stores,
      undefined,
      undefined,
      edit.parent.programs[0] ? importValues(edit.parent, files, edit.parent.programs[0], printCtx(writeBounds(bounds), stores)) : undefined,
      crossHost
    );
    const parentProgram = edit.parent.programs[0];
    if (!parentProgram) continue;
    const parentImported = importedModelCells(edit.parent, files, parentProgram, cells);
    seedDeclared(ctx, parentProgram, parentImported.map((cell) => cell.name));
    const fileCells = uniqueCells([
      ...topLevelCells(parentProgram, ctx, edit.parent, files),
      ...parentImported,
      ...missingStoreCells(
        stores,
        [...topLevelCells(parentProgram, ctx, edit.parent, files), ...parentImported],
        ctx.imports,
        cells
      )
    ]);
    bindNames(ctx, fileCells, parentProgram);
    for (const cell of edit.cells) {
      const childFn = call.fn;
      const split = childFn ? continuationOf(childFn, edit.child.programs[0] ?? parentProgram) : { prefix: [], resolve: [] };
      const editors: ActionIr[] = [];
      for (const other of namedFunctions(parentProgram)) {
        if (other.fn.async) continue;
        if (!writesName(other.fn, cell)) continue;
        const editorCtx = scopedPrint(other.fn, ctx);
        editors.push(
          action(ident(other.name, 'edit'), [
            ...editorCtx.binds,
            ...safePrint(bodyOf(other.fn), editorCtx.ctx, errors, edit.parent.file, lineOf(edit.parent, other.fn), other.name)
          ])
        );
      }
      editors.push(...templateEditors(edit.parent, cell, ctx, errors));
      const childEdits = childEditModel(edit.parent, files, cell, fileCells, ctx, errors);
      const uniqueEditors = uniqueActions([
        ...editors.filter((editor) => !childEdits.replaced.has(editor.name)),
        ...childEdits.editors
      ]).filter((editor) => editor.name !== ident(`${edit.prop}Cross`, 'crossEdit'));
      if (uniqueEditors.length === 0) continue;
      const thenCtx = cloneCtx(ctx);
      thenCtx.editValue = ctx.awaitValue;
      const callbackCtx = scopedPrint(edit.callback, thenCtx);
      const before = errors.length;
      const resolveBody = [
        ...safePrint(
          split.resolve.filter((stmt) => stmt.type !== 'ReturnStatement'),
          ctx,
          errors,
          edit.child.file,
          edit.line,
          `${edit.prop}Resolve`
        ),
        ...callbackCtx.binds,
        ...safePrint(bodyOf(edit.callback), callbackCtx.ctx, errors, edit.parent.file, edit.line, edit.prop)
      ];
      if (errors.length > before) continue;
      flows.push({
        kind: 'stale-write',
        id: `${edit.parent.file}:${edit.line}:${cell}:cross`,
        cell: cellId(edit.parent.file, cell),
        cellName: cell,
        file: edit.parent.file,
        line: edit.line,
        cells: withHostCells(
          withReferencedFunctions(
            uniqueCells([...fileCells, ...childEdits.cells, ...paramCells(edit.callback, ctx.editValue)]),
            parentProgram,
            ctx
          ),
          crossHost
        ),
        start: action(ident(`${edit.prop}Cross`, 'crossEdit'), [], []),
        resolve: action(`${ident(`${edit.prop}Cross`, 'crossEdit')}Resolve`, resolveBody),
        editors: uniqueEditors,
        optOutLastWriteWins: nearbyOptOut(edit.parent, edit.callback) || nearbyOptOut(edit.child, childFn ?? edit.callback)
      });
    }
  }

  const navigateSites = findNavigateSites(files);
  for (const file of files) {
    if (!isLoadFile(file)) continue;
    const navHost = new Map<string, string>();
    const ctx = printCtx(
      navBounds(bounds),
      new Set(),
      undefined,
      undefined,
      file.programs[0] ? importValues(file, files, file.programs[0], printCtx(navBounds(bounds), new Set())) : undefined,
      navHost
    );
    for (const program of file.programs) {
      const mutable = uniqueCells([...moduleMutable(program, ctx, file, files), ...importedMutable(file, files, program, ctx)]);
      bindNames(ctx, mutable, program);
      for (const fn of loadFunctions(program)) {
        const writes = mutable.some((cell) => writesName(fn, cell.name));
        if (!writes) continue;
        const split = continuationOf(fn, program);
        const resolveStmts = split.resolve.length > 0 ? split.resolve : bodyOf(fn);
        const line = lineOf(file, fn);
        const before = errors.length;
        bindNames(ctx, localsIn(fn, ctx));
        bindParams(ctx, fn);
        const startBody = safePrint(split.prefix, ctx, errors, file.file, line, 'load');
        const resolveBody = safePrint(resolveStmts, ctx, errors, file.file, line, 'loadResolve');
        if (errors.length > before) continue;
        const loadLocals = localsIn(fn, ctx);
        flows.push({
          kind: 'stale-nav',
          id: `${file.file}:${line}:nav`,
          file: file.file,
          line,
          cells: withHostCells(
            withReferencedFunctions(
              uniqueCells([...mutable, ...loadLocals, ...calledFunctionCells([fn, ...resolveStmts], program, ctx)]),
              program,
              ctx
            ),
            navHost
          ),
          start: action('load', startBody, loadLocals),
          resolve: action('loadResolve', resolveBody),
          navigate: action('navigate', [])
        });
        void navigateSites;
      }
    }
  }

  return { bounds, components, cells, flows, errors };
}

function functionNameFromAttach(file: ParsedFile, node: AstNode): string | undefined {
  if (node.type === 'Identifier') return identName(node);
  if (!file.template) return identName(node);
  let name: string | undefined;
  walkAst(file.template, (part) => {
    if (part.type !== 'AttachTag') return;
    const expr = asNode(part.expression);
    if (expr === node) name = identName(expr);
  });
  return name;
}

function templateMentions(file: ParsedFile, name: string): boolean {
  if (!file.template) return false;
  let found = false;
  const visit = (node: AstNode, insideComponent: boolean): void => {
    if (found) return;
    const component = node.type === 'Component' || node.type === 'InlineComponent';
    if (!insideComponent && !component && identName(node) === name) found = true;
    for (const child of childNodes(node)) visit(child, insideComponent || component);
  };
  visit(file.template, false);
  return found;
}

function childEditModel(
  parent: ParsedFile,
  files: ParsedFile[],
  cell: string,
  parentCells: ModelCell[],
  ctx: PrintCtx,
  errors: string[]
): { editors: ActionIr[]; cells: ModelCell[]; replaced: Set<string> } {
  const editors: ActionIr[] = [];
  const cells: ModelCell[] = [];
  const replaced = new Set<string>();
  if (!parent.template || !parent.programs[0]) return { editors, cells, replaced };
  const imports = parent.programs.flatMap((program) => importBindings(program));
  const parentProgram = parent.programs[0];
  walkAst(parent.template, (node) => {
    if (node.type !== 'Component' && node.type !== 'InlineComponent') return;
    const component = typeof node.name === 'string' ? node.name : undefined;
    if (!component) return;
    const binding = imports.find((item) => item.local === component);
    if (!binding) return;
    const child = resolveLocalFile(parent.abs, binding.source, files);
    const childProgram = child?.programs[0];
    if (!child || !childProgram) return;
    const passed = new Map<string, AstNode>();
    for (const item of Array.isArray(node.attributes) ? node.attributes : []) {
      const attr = asNode(item);
      if (!attr || attr.type !== 'Attribute' || typeof attr.name !== 'string') continue;
      const raw = attr.value;
      const values = Array.isArray(raw) ? raw : raw === true || raw === false || raw == null ? [] : [raw];
      let expr: AstNode | undefined;
      for (const part of values) {
        const value = asNode(part);
        if (value?.type === 'ExpressionTag') expr = asNode(value.expression);
        else if (value && FUNCTION_TYPES.has(value.type)) expr = value;
      }
      const fn =
        expr && FUNCTION_TYPES.has(expr.type)
          ? expr
          : expr?.type === 'Identifier'
            ? functionNamedInFile(parent, identName(expr) ?? '')
            : undefined;
      if (!fn) continue;
      const local = expr?.type === 'Identifier' ? identName(expr) : undefined;
      if (local) passed.set(attr.name, fn);
      if (local && writesName(fn, cell, parentProgram) && !templateMentions(parent, local)) replaced.add(local);
    }
    if (![...replaced].some((name) => [...passed.keys()].includes(name) || passed.has(name))) {
      const writesPassed = [...passed.entries()].some(([prop, fn]) => writesName(fn, cell, parentProgram) && !templateMentions(parent, prop));
      if (!writesPassed) return;
    }
    const handlers = namedFunctions(childProgram).filter((item) =>
      [...passed.keys()].some((prop) => {
        let calls = false;
        walkAst(item.fn, (part) => {
          if (part.type !== 'CallExpression') return;
          const callee = asNode(part.callee);
          const called = identName(callee) ?? (callee?.type === 'MemberExpression' ? identName(asNode(callee.property)) : undefined);
          if (called === prop) calls = true;
        });
        return calls;
      })
    );
    if (handlers.length === 0) return;
    const childCtx: PrintCtx = {
      ...ctx,
      bindings: new Set(ctx.bindings ?? []),
      functions: new Set(ctx.functions ?? []),
      calling: new Set()
    };
    childCtx.imports = new Map([...(ctx.imports ?? []), ...importValues(child, files, childProgram, childCtx)]);
    const parentNames = new Set(parentCells.map((item) => item.name));
    const childCells = topLevelCells(childProgram, childCtx, child, files).filter(
      (item) => !parentNames.has(item.name) && !passed.has(item.name) && !namedFunctions(parentProgram).some((fn) => fn.name === item.name)
    );
      const callbackCells: ModelCell[] = [];
    const parentFns = new Set(namedFunctions(parentProgram).map((item) => item.name));
    for (const [prop, fn] of passed) {
      childCtx.bindings?.add(prop);
      childCtx.functions?.add(prop);
      const asyncCallback = Boolean(fn.async) || containsAwait(fn);
      if (asyncCallback && (parentNames.has(prop) || parentFns.has(prop))) continue;
      callbackCells.push({
        name: prop,
        init: asyncCallback ? '() => {}' : printFunctionCell({ ...fn, id: { type: 'Identifier', name: prop } }, childCtx)
      });
    }
    bindNames(childCtx, [...parentCells, ...childCells, ...callbackCells], childProgram);
    for (const prop of passed.keys()) childCtx.functions?.add(prop);
    cells.push(...withReferencedFunctions(childCells, childProgram, childCtx), ...callbackCells);
    for (const handler of handlers) {
      const writesCell = [...passed.values()].some((fn) => writesName(fn, cell, parentProgram));
      if (!writesCell) continue;
      editors.push(
        action(ident(handler.name, 'childEdit'), safePrint(bodyOf(handler.fn), childCtx, errors, child.file, lineOf(child, handler.fn), handler.name))
      );
    }
  });
  return { editors, cells: uniqueCells(cells), replaced };
}

function templateEditors(file: ParsedFile, cell: string, ctx: PrintCtx, errors: string[]): ActionIr[] {
  if (!file.template) return [];
  const editors: ActionIr[] = [];
  const seen = new Set<string>();
  walkAst(file.template, (node) => {
    const bound = identName(asNode(node.expression));
    const boundCell = bound?.startsWith('$') ? bound.slice(1) : bound;
    if (node.type === 'BindDirective' && boundCell === cell) {
      const name = ident(`bind_${cell}`, 'bindEdit');
      if (seen.has(name)) return;
      seen.add(name);
      editors.push(action(name, [`  ${cell} = ${ctx.editValue};`]));
      return;
    }
    const eventName =
      node.type === 'OnDirective' || (node.type === 'Attribute' && typeof node.name === 'string' && /^on/i.test(node.name))
        ? String(node.name)
        : undefined;
    if (!eventName) return;
    const value = node.expression ?? (Array.isArray(node.value) ? node.value[0] : node.value);
    const expr = asNode(value)?.type === 'ExpressionTag' ? asNode(asNode(value)?.expression) : asNode(value);
    const fn = expr && FUNCTION_TYPES.has(expr.type) ? expr : undefined;
    if (!fn || fn.async || containsAwait(fn) || !writesName(fn, cell)) return;
    const name = ident(`${eventName}_${cell}`, 'templateEdit');
    if (seen.has(name)) return;
    seen.add(name);
    const editorCtx = scopedPrint(fn, ctx);
    editors.push(
      action(name, [
        ...editorCtx.binds,
        ...safePrint(bodyOf(fn), editorCtx.ctx, errors, file.file, lineOf(file, node), name)
      ])
    );
  });
  return editors;
}

function callsAsyncHelper(stmt: AstNode, program: AstNode): boolean {
  const expr = stmt.type === 'ExpressionStatement' ? asNode(stmt.expression) : undefined;
  const call =
    expr?.type === 'CallExpression'
      ? expr
      : expr?.type === 'ChainExpression' && asNode(expr.expression)?.type === 'CallExpression'
        ? asNode(expr.expression)
        : undefined;
  const callee = asNode(call?.callee);
  const local = identName(callee) ? functionFromArg(program, callee) : undefined;
  return Boolean(local && hasAsyncWork(local, program));
}

function assignsLoadHandler(stmt: AstNode): boolean {
  if (stmt.type !== 'ExpressionStatement') return false;
  const expr = asNode(stmt.expression);
  if (expr?.type !== 'AssignmentExpression') return false;
  const left = asNode(expr.left);
  if (left?.type !== 'MemberExpression' || left.computed) return false;
  const prop = identName(asNode(left.property));
  return prop === 'onload' || prop === 'onreadystatechange';
}

function isAsyncKickoff(stmt: AstNode): boolean {
  let hit = false;
  walkAst(stmt, (node) => {
    if (node.type === 'AwaitExpression' || node.type === 'ImportExpression') hit = true;
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'fetch' || name?.endsWith('.then') || name === 'then' || (name !== undefined && TIMER_START.has(name))) hit = true;
    }
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'then') hit = true;
  });
  return hit;
}

export function slicesOf(model: AppModel): FlowSlice[] {
  return model.flows
    .filter((flow) => !(flow.kind === 'stale-write' && flow.optOutLastWriteWins))
    .map((flow) => ({
      ...flow,
      bounds:
        flow.kind === 'stale-nav'
          ? navBounds(model.bounds)
          : flow.kind === 'stale-write' || flow.kind === 'form-half-apply'
            ? writeBounds(model.bounds)
            : model.bounds
    }));
}

export function emitSourceNames(flow: Flow): string[] {
  if (flow.kind === 'lifecycle-async') return [flow.start.name, flow.cleanup.name, flow.resolve.name, ...flow.cells.map((cell) => cell.name)];
  if (flow.kind === 'stale-write') return [flow.start.name, flow.resolve.name, ...flow.editors.map((item) => item.name), flow.cellName];
  if (flow.kind === 'stale-nav') return [flow.start.name, flow.resolve.name, flow.navigate.name];
  return [flow.start.name, flow.resolve.name, ...flow.watch];
}
