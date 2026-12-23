import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse } from 'svelte/compiler';
import { positionOf, walkAst, type AstNode, type ParsedFile } from './discover.ts';

export type Bounds = {
  maxGen: number;
  maxInflight: number;
  maxNav: number;
};

export const DEFAULT_BOUNDS: Bounds = { maxGen: 2, maxInflight: 2, maxNav: 2 };

export type ComponentIr = {
  id: string;
  file: string;
  line: number;
  mounted: string;
};

export type CellKind = 'state' | 'store' | 'context';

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
  writers: CellWriter[];
};

export type AsyncStartKind = 'direct' | 'helper-hop' | 'dynamic-import' | 'unknown-external';

export type LifecycleSiteKind = 'attach' | 'effect' | 'onmount';

export type AsyncStart = {
  kind: AsyncStartKind;
  file: string;
  line: number;
  name?: string;
};

export type LifecycleAsyncFlow = {
  kind: 'lifecycle-async';
  id: string;
  component: string;
  file: string;
  line: number;
  site: LifecycleSiteKind;
  asyncStarts: AsyncStart[];
  cancelGate: boolean;
};

export type StaleWriteFlow = {
  kind: 'stale-write';
  id: string;
  cell: string;
  file: string;
  line: number;
  asyncWriter: { file: string; line: number; name?: string };
  editWriters: Array<{ file: string; line: number; name?: string; crossFile?: boolean }>;
  hasGenerationGuard: boolean;
  optOutLastWriteWins: boolean;
};

export type StaleNavFlow = {
  kind: 'stale-nav';
  id: string;
  file: string;
  line: number;
  loadSite: { file: string; line: number };
  navigateSites: Array<{ file: string; line: number }>;
  hasTokenGuard: boolean;
};

export type FormHalfApplyFlow = {
  kind: 'form-half-apply';
  id: string;
  file: string;
  line: number;
  cells: string[];
  writer: { file: string; line: number; name?: string };
};

export type Flow = LifecycleAsyncFlow | StaleWriteFlow | StaleNavFlow | FormHalfApplyFlow;

export type FlowSlice = Flow & { bounds: Bounds };

export type AppModel = {
  bounds: Bounds;
  components: ComponentIr[];
  cells: CellIr[];
  flows: Flow[];
};

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const CANCEL_NAMES =
  /^(cancelled|canceled|stale|aborted|ignore|ignored|token|generation|gen|seq|alive|current|superseded|destroyed|destroy|disposed|mounted|done|running|valid|controller)$/i;
const OWNERSHIP_NAME =
  /^(editing|isEditing|edit|token|gen|generation|seq|expandGen|requestId|version|alive|disposed|cancelled|canceled|stale|aborted)$/i;
const EDIT_HANDLER = /^(on)?(text)?(change|input|edit|editingchange)$/i;
const LAST_WRITE_WINS = /svelte-tla-ignore:\s*last-write-wins/;
const TOKEN_NAME = /^(nav_token|loadTok|loadToken|requestId|generation|gen|seq|token)$/i;
const PROMISE_METHODS = new Set(['then', 'catch', 'finally']);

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
  }
  if (node.type === 'MemberExpression' && node.computed) {
    return identName(asNode(node.object));
  }
  return undefined;
}

function memberRoot(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'ChainExpression') return memberRoot(asNode(node.expression));
  if (node.type === 'MemberExpression') return memberRoot(asNode(node.object));
  return undefined;
}

function patternNames(node: AstNode | undefined): string[] {
  if (!node) return [];
  if (node.type === 'Identifier' && typeof node.name === 'string') return [node.name];
  if (node.type === 'AssignmentPattern') return patternNames(asNode(node.left));
  if (node.type === 'RestElement') return patternNames(asNode(node.argument));
  if (node.type === 'ObjectPattern') {
    const names: string[] = [];
    const props = Array.isArray(node.properties) ? node.properties : [];
    for (const item of props) {
      const prop = asNode(item);
      if (!prop) continue;
      if (prop.type === 'RestElement') names.push(...patternNames(prop));
      else names.push(...patternNames(asNode(prop.value)));
    }
    return names;
  }
  if (node.type === 'ArrayPattern') {
    const names: string[] = [];
    const elements = Array.isArray(node.elements) ? node.elements : [];
    for (const item of elements) names.push(...patternNames(asNode(item)));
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

function importedLocals(program: AstNode, source: string, exported: string): Set<string> {
  const names = new Set<string>();
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    if (!node || node.type !== 'ImportDeclaration') continue;
    const spec = asNode(node.source);
    if (!spec || spec.value !== source) continue;
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers : [];
    for (const item of specifiers) {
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
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    if (!node || node.type !== 'ImportDeclaration') continue;
    const source = asNode(node.source)?.value;
    if (typeof source !== 'string') continue;
    const specifiers = Array.isArray(node.specifiers) ? node.specifiers : [];
    for (const item of specifiers) {
      const specifier = asNode(item);
      if (!specifier) continue;
      const local = identName(asNode(specifier.local));
      if (!local) continue;
      if (specifier.type === 'ImportDefaultSpecifier') {
        out.push({ local, source, imported: 'default', kind: 'default' });
      } else if (specifier.type === 'ImportNamespaceSpecifier') {
        out.push({ local, source, imported: '*', kind: 'namespace' });
      } else if (specifier.type === 'ImportSpecifier') {
        const imported = identName(asNode(specifier.imported)) ?? local;
        out.push({ local, source, imported, kind: 'named' });
      }
    }
  }
  return out;
}

function isExternalSource(source: string): boolean {
  return !source.startsWith('.') && !source.startsWith('/') && !source.startsWith('$');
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

function parseLoose(abs: string, source: string, root: string): ParsedFile | undefined {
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
      return file;
    }
    const ts = abs.endsWith('.ts') || abs.endsWith('.svelte.ts');
    const open = ts ? '<script module lang="ts">' : '<script module>';
    const wrapped = `${open}\n${source}\n</script>`;
    const ast = parse(wrapped, { modern: true, filename: abs }) as {
      module?: { content?: unknown } | null;
    };
    const programs: AstNode[] = [];
    if (asNode(ast.module?.content)) programs.push(asNode(ast.module?.content)!);
    return {
      file: relative(root, abs) || abs,
      abs,
      source,
      lineOffset: 1,
      astOffset: open.length + 1,
      programs
    };
  } catch {
    return undefined;
  }
}

function functionFromArg(program: AstNode, arg: AstNode | undefined): AstNode | undefined {
  if (!arg) return undefined;
  if (FUNCTION_TYPES.has(arg.type) && arg.type !== 'FunctionDeclaration') return arg;
  const name = identName(arg);
  if (!name) return undefined;
  let found: AstNode | undefined;
  walkAst(program, (node) => {
    if (found) return;
    if (node.type === 'FunctionDeclaration' && identName(asNode(node.id)) === name) found = node;
    if (node.type === 'VariableDeclarator' && identName(asNode(node.id)) === name) {
      const init = asNode(node.init);
      if (init && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')) found = init;
    }
  });
  return found;
}

function functionNamedInFile(file: ParsedFile, name: string): AstNode | undefined {
  for (const program of file.programs) {
    const found = functionFromArg(program, { type: 'Identifier', name, start: 0, end: 0 });
    if (found) return found;
  }
  return undefined;
}

function collectReturns(fn: AstNode): AstNode[] {
  const body = asNode(fn.body);
  if (!body) return [];
  if (fn.type === 'ArrowFunctionExpression' && fn.expression) return [body];
  const returns: AstNode[] = [];
  const visit = (node: AstNode): void => {
    if (node !== body && FUNCTION_TYPES.has(node.type)) return;
    if (node.type === 'ReturnStatement' && asNode(node.argument)) returns.push(asNode(node.argument)!);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) visit(child);
        }
      } else {
        const child = asNode(value);
        if (child) visit(child);
      }
    }
  };
  visit(body);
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

function walkWithCallees(
  fn: AstNode,
  program: AstNode,
  visit: (node: AstNode) => void,
  seen = new Set<AstNode>(),
  depth = 0
): void {
  if (seen.has(fn) || depth > 8) return;
  seen.add(fn);
  walkAst(fn, (node) => {
    visit(node);
    if (node.type === 'NewExpression' || node.type === 'CallExpression') {
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      for (const item of args) {
        const arg = asNode(item);
        if (!arg) continue;
        if (FUNCTION_TYPES.has(arg.type)) walkWithCallees(arg, program, visit, seen, depth + 1);
        else {
          const resolved = functionFromArg(program, arg);
          if (resolved) walkWithCallees(resolved, program, visit, seen, depth + 1);
        }
      }
      const callee = asNode(node.callee);
      const name = identName(callee);
      if (name) {
        const local = functionFromArg(program, callee);
        if (local) walkWithCallees(local, program, visit, seen, depth + 1);
      }
    }
  });
}

function localsDeclaredIn(fn: AstNode): Set<string> {
  const names = new Set<string>();
  const addParams = (node: AstNode): void => {
    const params = Array.isArray(node.params) ? node.params : [];
    for (const param of params) {
      for (const name of patternNames(asNode(param))) names.add(name);
    }
  };
  addParams(fn);
  walkAst(fn, (part) => {
    if (part !== fn && FUNCTION_TYPES.has(part.type)) addParams(part);
    if (part.type === 'VariableDeclarator') {
      for (const name of patternNames(asNode(part.id))) names.add(name);
    }
  });
  return names;
}

function hasPromiseAsync(fn: AstNode, program: AstNode): boolean {
  let found = Boolean(fn.async);
  walkWithCallees(fn, program, (node) => {
    if (node.type === 'AwaitExpression' || node.type === 'ImportExpression') found = true;
    if (node.type === 'ForOfStatement' && node.await) found = true;
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'fetch' || name === 'Promise' || name === 'then' || name?.endsWith('.then') || name?.endsWith('.getUserMedia')) {
        found = true;
      }
    }
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'then') found = true;
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'getUserMedia') found = true;
    if (node.type === 'NewExpression' && identName(asNode(node.callee)) === 'Promise') found = true;
  });
  return found;
}

function hasTimerAsync(fn: AstNode, program: AstNode): boolean {
  let found = false;
  walkWithCallees(fn, program, (node) => {
    if (node.type !== 'CallExpression') return;
    const name = calleeName(asNode(node.callee));
    if (name === 'setTimeout' || name === 'setInterval' || name === 'requestAnimationFrame' || name === 'queueMicrotask') {
      found = true;
    }
  });
  return found;
}

function callsTimerCancel(node: AstNode): boolean {
  let found = false;
  walkAst(node, (part) => {
    if (part.type !== 'CallExpression') return;
    const name = calleeName(asNode(part.callee));
    if (
      name === 'clearTimeout' ||
      name === 'clearInterval' ||
      name === 'cancelAnimationFrame' ||
      name === 'disconnect' ||
      name?.endsWith('.disconnect') ||
      name === 'removeEventListener' ||
      name?.endsWith('.removeEventListener')
    ) {
      found = true;
    }
  });
  return found;
}

function cleanupGateWrites(fn: AstNode, program: AstNode): Set<string> {
  const gates = new Set<string>();
  for (const cleanup of cleanupFunctions(fn, program)) {
    walkAst(cleanup, (node) => {
      if (node.type !== 'AssignmentExpression') return;
      const name = identName(asNode(node.left)) ?? memberRoot(asNode(node.left));
      if (name && CANCEL_NAMES.test(name)) gates.add(name);
    });
  }
  return gates;
}

function continuationReadsGates(fn: AstNode, program: AstNode, gates: Set<string>): boolean {
  if (gates.size === 0) return false;
  let hit = false;
  walkWithCallees(fn, program, (node) => {
    if (hit) return;
    if (node.type === 'Identifier' && typeof node.name === 'string' && gates.has(node.name)) hit = true;
  });
  return hit;
}

function hasCancelGuard(fn: AstNode, program: AstNode): boolean {
  const locals = localsDeclaredIn(fn);
  let found = false;
  walkWithCallees(fn, program, (node) => {
    if (node.type === 'Identifier' && typeof node.name === 'string' && CANCEL_NAMES.test(node.name) && locals.has(node.name)) {
      found = true;
    }
    if (node.type === 'NewExpression' && identName(asNode(node.callee)) === 'AbortController') found = true;
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'abort' || name?.endsWith('.abort')) found = true;
    }
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'aborted') found = true;
  });
  if (found) return true;
  const gates = cleanupGateWrites(fn, program);
  if (gates.size > 0 && continuationReadsGates(fn, program, gates)) return true;
  if (hasPromiseAsync(fn, program)) return false;
  if (!hasTimerAsync(fn, program)) return false;
  return cleanupFunctions(fn, program).some((cleanup) => callsTimerCancel(cleanup));
}

function attachmentBodies(file: ParsedFile, expr: AstNode | undefined): AstNode[] {
  if (!expr) return [];
  if (expr.type === 'ArrowFunctionExpression' || expr.type === 'FunctionExpression') return [expr];
  if (expr.type === 'Identifier') {
    const name = identName(expr);
    const found = name ? functionNamedInFile(file, name) : undefined;
    return found ? [found] : [];
  }
  if (expr.type === 'LogicalExpression') {
    return [...attachmentBodies(file, asNode(expr.left)), ...attachmentBodies(file, asNode(expr.right))];
  }
  if (expr.type === 'ConditionalExpression') {
    return [...attachmentBodies(file, asNode(expr.consequent)), ...attachmentBodies(file, asNode(expr.alternate))];
  }
  if (expr.type === 'CallExpression') {
    const factoryName = calleeName(asNode(expr.callee));
    if (!factoryName) return [];
    const factory = functionNamedInFile(file, factoryName);
    if (!factory) return [];
    const found: AstNode[] = [];
    for (const value of collectReturns(factory)) {
      if (FUNCTION_TYPES.has(value.type)) found.push(value);
      if (value.type === 'Identifier') {
        const named = identName(value);
        const resolved = named ? functionNamedInFile(file, named) : undefined;
        if (resolved) found.push(resolved);
      }
    }
    return found;
  }
  return [];
}

function walkParents(
  node: AstNode,
  visit: (node: AstNode, parent: AstNode | undefined, grand: AstNode | undefined) => void,
  parent?: AstNode,
  grand?: AstNode
): void {
  visit(node, parent, grand);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        const child = asNode(item);
        if (child) walkParents(child, visit, node, parent);
      }
    } else {
      const child = asNode(value);
      if (child) walkParents(child, visit, node, parent);
    }
  }
}

function usedAsPromise(node: AstNode, parent: AstNode | undefined, grand: AstNode | undefined): boolean {
  const subject = parent?.type === 'ChainExpression' ? parent : node;
  const up = parent?.type === 'ChainExpression' ? grand : parent;
  if (up?.type === 'AwaitExpression' && asNode(up.argument) === subject) return true;
  if (up?.type === 'ForOfStatement' && up.await && asNode(up.right) === subject) return true;
  if (up?.type === 'MemberExpression') {
    const object = asNode(up.object);
    const prop = identName(asNode(up.property));
    if ((object === subject || object === node) && prop && PROMISE_METHODS.has(prop)) return true;
  }
  return false;
}

function effectCallee(node: AstNode): boolean {
  const name = calleeName(asNode(node.callee));
  return name === '$effect' || name === '$effect.pre';
}

function writesName(node: AstNode | undefined, name: string): boolean {
  if (!node) return false;
  let found = false;
  walkAst(node, (part) => {
    if (part.type === 'AssignmentExpression') {
      const root = identName(asNode(part.left)) ?? memberRoot(asNode(part.left));
      if (root === name || root === `$${name}`) found = true;
    }
    if (part.type === 'UpdateExpression') {
      const root = identName(asNode(part.argument)) ?? memberRoot(asNode(part.argument));
      if (root === name || root === `$${name}`) found = true;
    }
    if (part.type === 'CallExpression') {
      const callee = asNode(part.callee);
      if (callee?.type === 'MemberExpression' && !callee.computed) {
        const object = identName(asNode(callee.object)) ?? memberRoot(asNode(callee.object));
        const method = identName(asNode(callee.property));
        if (object === name && (method === 'set' || method === 'update')) found = true;
      }
    }
  });
  return found;
}

function awaitStarts(fn: AstNode): number[] {
  const starts: number[] = [];
  walkAst(fn, (node) => {
    if (node.type === 'AwaitExpression' || node.type === 'ImportExpression') starts.push(node.start);
    if (node.type === 'ForOfStatement' && node.await) starts.push(node.start);
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'then') starts.push(node.start);
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'then' || name?.endsWith('.then') || name === 'fetch') starts.push(node.start);
    }
  });
  return starts;
}

function hasOwnershipGuardAfter(fn: AstNode, after: number): boolean {
  let hit = false;
  walkAst(fn, (node) => {
    if (hit || node.start < after) return;
    if (node.type === 'Identifier' && typeof node.name === 'string' && OWNERSHIP_NAME.test(node.name)) hit = true;
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'aborted') hit = true;
  });
  return hit;
}

function nearbyOptOut(file: ParsedFile, node: AstNode): boolean {
  const from = Math.max(0, node.start - file.astOffset - 240);
  const to = Math.min(file.source.length, node.end - file.astOffset + 80);
  return LAST_WRITE_WINS.test(file.source.slice(from, to));
}

function templateBindNames(file: ParsedFile): Set<string> {
  const names = new Set<string>();
  if (!file.template) return names;
  walkAst(file.template, (node) => {
    if (node.type === 'BindDirective') {
      const expr = asNode(node.expression) ?? asNode(Array.isArray(node.value) ? asNode(node.value[0])?.expression : asNode(node.value)?.expression);
      const name = identName(expr) ?? memberRoot(expr);
      if (name) names.add(name.replace(/^\$/, ''));
    }
  });
  return names;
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
    if (node.type !== 'CallExpression') return;
    const name = calleeName(asNode(node.callee));
    if (name !== 'setContext' && name !== 'getContext') return;
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    if (name === 'getContext') {
      return;
    }
    const value = asNode(args[1]);
    if (!value) return;
    if (value.type === 'Identifier' && typeof value.name === 'string') names.add(value.name);
    if (value.type === 'ObjectExpression') {
      const props = Array.isArray(value.properties) ? value.properties : [];
      for (const item of props) {
        const prop = asNode(item);
        const key = identName(asNode(prop?.key)) ?? identName(asNode(prop?.value));
        if (key) names.add(key);
      }
    }
  });
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const init = asNode(node.init);
    if (init?.type !== 'CallExpression' || calleeName(asNode(init.callee)) !== 'getContext') return;
    for (const name of patternNames(asNode(node.id))) names.add(name);
  });
  return names;
}

function collectPropNames(program: AstNode): Set<string> {
  const names = new Set<string>();
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    if (runeName(asNode(node.init)) !== '$props') return;
    for (const name of patternNames(asNode(node.id))) names.add(name);
  });
  return names;
}

function enclosingFunction(program: AstNode, target: AstNode): AstNode | undefined {
  let found: AstNode | undefined;
  const visit = (node: AstNode, current: AstNode | undefined): void => {
    const next = FUNCTION_TYPES.has(node.type) ? node : current;
    if (node === target) found = next;
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) visit(child, next);
        }
      } else {
        const child = asNode(value);
        if (child) visit(child, next);
      }
    }
  };
  visit(program, undefined);
  return found;
}

function functionNameOf(program: AstNode, fn: AstNode | undefined): string | undefined {
  if (!fn) return undefined;
  let name: string | undefined;
  walkAst(program, (node) => {
    if (name) return;
    if (node.type === 'FunctionDeclaration' && node === fn) name = identName(asNode(node.id));
    if (node.type === 'VariableDeclarator' && asNode(node.init) === fn) name = identName(asNode(node.id));
  });
  if (!name && fn.type === 'FunctionDeclaration') name = identName(asNode(fn.id));
  return name;
}

function isAsyncFn(fn: AstNode | undefined): boolean {
  if (!fn) return false;
  return Boolean(fn.async) || awaitStarts(fn).length > 0;
}

function writesAfterAwait(fn: AstNode, name: string): boolean {
  const awaits = awaitStarts(fn);
  const after = awaits.length > 0 ? Math.min(...awaits) : fn.async ? fn.start : undefined;
  if (after === undefined) return false;
  let found = false;
  walkAst(fn, (part) => {
    if (part.start < after) return;
    if (part.type === 'AssignmentExpression' || part.type === 'UpdateExpression') {
      const target = part.type === 'AssignmentExpression' ? asNode(part.left) : asNode(part.argument);
      const root = identName(target) ?? memberRoot(target);
      if (root === name || root === `$${name}`) found = true;
    }
    if (part.type === 'CallExpression') {
      const callee = asNode(part.callee);
      if (callee?.type === 'MemberExpression' && !callee.computed) {
        const object = identName(asNode(callee.object)) ?? memberRoot(asNode(callee.object));
        const method = identName(asNode(callee.property));
        if (object === name && (method === 'set' || method === 'update')) found = true;
      }
      if (identName(callee) === name) found = true;
    }
  });
  return found;
}

function collectAsyncStarts(
  file: ParsedFile,
  program: AstNode,
  fn: AstNode,
  files: ParsedFile[],
  imports: ImportBinding[]
): AsyncStart[] {
  const starts: AsyncStart[] = [];
  const seen = new Set<string>();
  const push = (start: AsyncStart): void => {
    const key = `${start.kind}:${start.file}:${start.line}:${start.name ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    starts.push(start);
  };
  const bodyHasAsync = (node: AstNode): boolean => {
    let hit = false;
    walkAst(node, (part) => {
      if (part.type === 'AwaitExpression' || part.type === 'ImportExpression') hit = true;
      if (part.type === 'ForOfStatement' && part.await) hit = true;
      if (part.type === 'CallExpression') {
        const name = calleeName(asNode(part.callee));
        if (
          name === 'fetch' ||
          name === 'setTimeout' ||
          name === 'setInterval' ||
          name === 'requestAnimationFrame' ||
          name === 'queueMicrotask' ||
          name?.endsWith('.then') ||
          name?.endsWith('.getUserMedia')
        ) {
          hit = true;
        }
      }
      if (part.type === 'MemberExpression' && identName(asNode(part.property)) === 'then') hit = true;
    });
    return hit || Boolean(node.async);
  };

  if (bodyHasAsync(fn) && !hasHelperOnly(fn, program)) {
    push({ kind: 'direct', file: file.file, line: lineOf(file, fn) });
  }

  const promiseLocals = new Map<string, { node: AstNode; name: string }>();
  const pendingExternal: Array<{ node: AstNode; name: string; used: boolean }> = [];

  const externalCallName = (node: AstNode): string | undefined => {
    if (node.type !== 'CallExpression') return undefined;
    const callee = asNode(node.callee);
    const name = identName(callee);
    if (name) {
      const binding = imports.find((item) => item.local === name);
      if (binding && isExternalSource(binding.source)) return name;
    }
    if (callee?.type === 'MemberExpression') {
      const object = identName(asNode(callee.object));
      const binding = object ? imports.find((item) => item.local === object) : undefined;
      if (binding && isExternalSource(binding.source)) {
        return `${object}.${identName(asNode(callee.property)) ?? ''}`;
      }
    }
    return undefined;
  };

  walkParents(fn, (node, parent, grand) => {
    if (node.type === 'CallExpression') {
      const callee = asNode(node.callee);
      const name = identName(callee);
      if (name) {
        const local = functionFromArg(program, callee);
        if (local && bodyHasAsync(local)) {
          push({ kind: 'helper-hop', file: file.file, line: lineOf(file, node), name });
        }
        const binding = imports.find((item) => item.local === name);
        if (binding && !isExternalSource(binding.source)) {
          const target = resolveLocalFile(file.abs, binding.source, files);
          if (target) {
            const exported = exportedFunction(target, binding.imported === 'default' ? name : binding.imported);
            if (exported && (isAsyncFn(exported) || bodyHasAsync(exported))) {
              push({ kind: 'helper-hop', file: target.file, line: lineOf(target, exported), name: binding.imported });
            }
          }
        }
      }
      const external = externalCallName(node);
      if (external) {
        const used = usedAsPromise(node, parent, grand);
        pendingExternal.push({ node, name: external, used });
        if (parent?.type === 'VariableDeclarator' && asNode(parent.init) === node) {
          const local = identName(asNode(parent.id));
          if (local) promiseLocals.set(local, { node, name: external });
        }
        if (
          parent?.type === 'AssignmentExpression' &&
          asNode(parent.right) === node &&
          identName(asNode(parent.left))
        ) {
          promiseLocals.set(identName(asNode(parent.left)) as string, { node, name: external });
        }
      }
    }
    if (node.type === 'ImportExpression') {
      const source = asNode(node.source);
      const spec = typeof source?.value === 'string' ? source.value : undefined;
      if (spec && (spec.startsWith('.') || spec.startsWith('/'))) {
        const target = resolveLocalFile(file.abs, spec, files);
        if (target) {
          push({ kind: 'dynamic-import', file: target.file, line: lineOf(file, node), name: spec });
        } else {
          push({ kind: 'unknown-external', file: file.file, line: lineOf(file, node), name: spec });
        }
      } else {
        push({
          kind: spec ? 'unknown-external' : 'dynamic-import',
          file: file.file,
          line: lineOf(file, node),
          ...(spec ? { name: spec } : {})
        });
      }
    }
  });

  walkParents(fn, (node, parent, grand) => {
    if (node.type === 'Identifier' && typeof node.name === 'string' && promiseLocals.has(node.name)) {
      if (
        usedAsPromise(node, parent, grand) ||
        parent?.type === 'AwaitExpression' ||
        (parent?.type === 'ForOfStatement' && parent.await)
      ) {
        const start = promiseLocals.get(node.name);
        if (start) pendingExternal.push({ node: start.node, name: start.name, used: true });
      }
    }
  });
  for (const start of pendingExternal) {
    if (!start.used) continue;
    push({ kind: 'unknown-external', file: file.file, line: lineOf(file, start.node), name: start.name });
  }

  walkWithCallees(fn, program, (node) => {
    if (node === fn) return;
    if (node.type === 'ImportExpression') {
      const source = asNode(node.source);
      const spec = typeof source?.value === 'string' ? source.value : undefined;
      push({
        kind: spec && !spec.startsWith('.') ? 'unknown-external' : 'dynamic-import',
        file: file.file,
        line: lineOf(file, node),
        ...(spec ? { name: spec } : {})
      });
    }
  });

  if (starts.length === 0 && (hasPromiseAsync(fn, program) || hasTimerAsync(fn, program))) {
    push({ kind: hasHelperOnly(fn, program) ? 'helper-hop' : 'direct', file: file.file, line: lineOf(file, fn) });
  }
  return starts;
}

function hasHelperOnly(fn: AstNode, program: AstNode): boolean {
  if (hasPromiseAsync(fn, fn) || hasTimerAsync(fn, fn)) return false;
  return hasPromiseAsync(fn, program) || hasTimerAsync(fn, program);
}

function exportedFunction(file: ParsedFile, name: string): AstNode | undefined {
  for (const program of file.programs) {
    const body = Array.isArray(program.body) ? program.body : [];
    for (const stmt of body) {
      const node = asNode(stmt);
      if (!node) continue;
      if (node.type === 'ExportNamedDeclaration') {
        const decl = asNode(node.declaration);
        if (decl?.type === 'FunctionDeclaration' && identName(asNode(decl.id)) === name) return decl;
        if (decl?.type === 'VariableDeclaration') {
          const declarations = Array.isArray(decl.declarations) ? decl.declarations : [];
          for (const item of declarations) {
            const declarator = asNode(item);
            if (identName(asNode(declarator?.id)) === name) {
              const init = asNode(declarator?.init);
              if (init && FUNCTION_TYPES.has(init.type)) return init;
            }
          }
        }
      }
      if (node.type === 'ExportDefaultDeclaration') {
        const decl = asNode(node.declaration);
        if (decl && FUNCTION_TYPES.has(decl.type)) return decl;
      }
      if (node.type === 'FunctionDeclaration' && identName(asNode(node.id)) === name) return node;
    }
    const local = functionFromArg(program, { type: 'Identifier', name, start: 0, end: 0 });
    if (local) return local;
  }
  return undefined;
}

function componentId(file: string): string {
  return file.replace(/[^\w]+/g, '_');
}

function cellId(file: string, name: string): string {
  return `${file}#${name}`;
}

function isLoadFile(file: ParsedFile): boolean {
  const base = file.file.split(/[\\/]/).pop() ?? file.file;
  return /^(?:\+(?:page|layout)(?:\.server)?)\.[cm]?[jt]s$/.test(base);
}

function loadFunctions(program: AstNode): AstNode[] {
  const found: AstNode[] = [];
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    if (!node) continue;
    if (node.type === 'ExportNamedDeclaration') {
      const decl = asNode(node.declaration);
      if (decl?.type === 'FunctionDeclaration' && identName(asNode(decl.id)) === 'load') found.push(decl);
      if (decl?.type === 'VariableDeclaration') {
        const declarations = Array.isArray(decl.declarations) ? decl.declarations : [];
        for (const item of declarations) {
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

function moduleMutableNames(program: AstNode): Set<string> {
  const names = new Set<string>();
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    if (!node) continue;
    const declaration =
      node.type === 'VariableDeclaration'
        ? node
        : node.type === 'ExportNamedDeclaration'
          ? asNode(node.declaration)
          : undefined;
    if (!declaration || declaration.type !== 'VariableDeclaration') continue;
    const declarations = Array.isArray(declaration.declarations) ? declaration.declarations : [];
    for (const item of declarations) {
      const decl = asNode(item);
      const name = identName(asNode(decl?.id));
      if (!name) continue;
      if (declaration.kind === 'let' || declaration.kind === 'var') names.add(name);
      const init = asNode(decl?.init);
      const initName = calleeName(init?.type === 'CallExpression' ? asNode(init.callee) : undefined);
      if (initName === '$state' || initName === '$state.raw') names.add(name);
    }
  }
  return names;
}

function scopeBindings(node: AstNode): string[] {
  const names: string[] = [];
  if (FUNCTION_TYPES.has(node.type)) {
    const params = Array.isArray(node.params) ? node.params : [];
    for (const param of params) names.push(...patternNames(asNode(param)));
  }
  if (node.type === 'CatchClause') names.push(...patternNames(asNode(node.param)));
  if (node.type === 'BlockStatement' || node.type === 'Program') {
    const body = Array.isArray(node.body) ? node.body : [];
    for (const stmt of body) {
      const item = asNode(stmt);
      if (!item) continue;
      const declaration =
        item.type === 'VariableDeclaration'
          ? item
          : item.type === 'FunctionDeclaration'
            ? item
            : undefined;
      if (!declaration) continue;
      if (declaration.type === 'FunctionDeclaration') {
        const name = identName(asNode(declaration.id));
        if (name) names.push(name);
        continue;
      }
      const declarations = Array.isArray(declaration.declarations) ? declaration.declarations : [];
      for (const entry of declarations) names.push(...patternNames(asNode(asNode(entry)?.id)));
    }
  }
  return names;
}

function shadowed(scopes: Set<string>[], name: string): boolean {
  return scopes.some((scope) => scope.has(name));
}

function loopBindings(node: AstNode): string[] {
  if (node.type !== 'ForOfStatement' && node.type !== 'ForInStatement' && node.type !== 'ForStatement') return [];
  const left = asNode(node.type === 'ForStatement' ? node.init : node.left);
  if (left?.type !== 'VariableDeclaration') return [];
  const names: string[] = [];
  const declarations = Array.isArray(left.declarations) ? left.declarations : [];
  for (const entry of declarations) names.push(...patternNames(asNode(asNode(entry)?.id)));
  return names;
}

function walkScoped(
  root: AstNode,
  visit: (node: AstNode, parent: AstNode | undefined, isShadowed: (name: string) => boolean) => void
): void {
  const walk = (node: AstNode, parent: AstNode | undefined, scopes: Set<string>[]): void => {
    if (node !== root && FUNCTION_TYPES.has(node.type)) return;
    const next = [...scopes, new Set(scopeBindings(node))];
    visit(node, parent, (name) => shadowed(next, name));
    const loop = loopBindings(node);
    const withLoop = loop.length > 0 ? [...next, new Set(loop)] : next;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      const childScopes =
        ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && key === 'right') ||
        (node.type === 'ForStatement' && key === 'init')
          ? next
          : withLoop;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) walk(child, node, childScopes);
        }
      } else {
        const child = asNode(value);
        if (child) walk(child, node, childScopes);
      }
    }
  };
  walk(root, undefined, []);
}

function loadUsesModuleCache(fn: AstNode, names: Set<string>, program: AstNode): boolean {
  if (names.size === 0) return false;
  let found = false;
  for (const owner of loadReachable(fn, program)) {
    walkScoped(owner, (node, parent, isShadowed) => {
      if (node.type === 'Identifier' && typeof node.name === 'string' && names.has(node.name) && !isShadowed(node.name)) {
        const skip =
          (parent?.type === 'MemberExpression' && asNode(parent.property) === node && !parent.computed) ||
          (parent?.type === 'Property' && asNode(parent.key) === node && !parent.computed) ||
          (parent?.type === 'VariableDeclarator' && asNode(parent.id) === node);
        if (!skip) found = true;
      }
      if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
        const target = node.type === 'AssignmentExpression' ? asNode(node.left) : asNode(node.argument);
        const root = identName(target) ?? memberRoot(target);
        if (root && names.has(root) && !isShadowed(root)) found = true;
      }
    });
  }
  return found;
}

function awaitCompletions(fn: AstNode): number[] {
  const ends: number[] = [];
  walkAst(fn, (node) => {
    if (node.type === 'AwaitExpression') ends.push(node.end);
    if (node.type === 'ForOfStatement' && node.await) ends.push(node.end);
  });
  return ends;
}

type NameBinding =
  | { kind: 'object'; node: AstNode }
  | { kind: 'function'; node: AstNode }
  | { kind: 'alias'; node: AstNode }
  | { kind: 'opaque' }
  | { kind: 'unbound' };

function containsPos(block: AstNode, at: AstNode): boolean {
  return at.start >= block.start && at.end <= block.end;
}

const CONDITIONAL_TYPES = new Set([
  'IfStatement',
  'ConditionalExpression',
  'LogicalExpression',
  'SwitchStatement',
  'SwitchCase',
  'ForStatement',
  'ForOfStatement',
  'ForInStatement',
  'WhileStatement',
  'DoWhileStatement',
  'TryStatement',
  'CatchClause'
]);

function bindingFromInit(init: AstNode | undefined): NameBinding {
  if (init?.type === 'ObjectExpression') return { kind: 'object', node: init };
  if (init && FUNCTION_TYPES.has(init.type)) return { kind: 'function', node: init };
  if (init?.type === 'Identifier') return { kind: 'alias', node: init };
  return { kind: 'opaque' };
}

function usedInNestedFunction(fn: AstNode, at: AstNode): boolean {
  let found = false;
  const walk = (node: AstNode): void => {
    if (found) return;
    if (node !== fn && FUNCTION_TYPES.has(node.type)) {
      if (containsPos(node, at)) found = true;
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) walk(child);
        }
      } else {
        const child = asNode(value);
        if (child) walk(child);
      }
    }
  };
  walk(fn);
  return found;
}

function lookupNamesInFunction(fn: AstNode, name: string, at: AstNode): NameBinding[] {
  const params = Array.isArray(fn.params) ? fn.params : [];
  for (const param of params) {
    if (patternNames(asNode(param)).includes(name)) return [{ kind: 'opaque' }];
  }
  let best: { depth: number; binding: NameBinding } | undefined;
  const vars: Array<{ start: number; binding: NameBinding; conditional: boolean; hasInit: boolean }> = [];
  const isScope = (node: AstNode): boolean =>
    node === fn ||
    node.type === 'BlockStatement' ||
    node.type === 'Program' ||
    node.type === 'ForStatement' ||
    node.type === 'ForOfStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'SwitchStatement' ||
    node.type === 'CatchClause';
  const walk = (node: AstNode, blocks: AstNode[], declKind: string | undefined, conditional: boolean): void => {
    if (node !== fn && FUNCTION_TYPES.has(node.type)) {
      if (node.type === 'FunctionDeclaration' && identName(asNode(node.id)) === name) {
        const scope = blocks[blocks.length - 1] ?? fn;
        if (scope === fn || containsPos(scope, at)) {
          const depth = blocks.length;
          if (!best || depth >= best.depth) best = { depth, binding: { kind: 'function', node } };
        }
      }
      return;
    }
    const nextBlocks = isScope(node) ? [...blocks, node] : blocks;
    const nextConditional = conditional || CONDITIONAL_TYPES.has(node.type);
    if (node.type === 'VariableDeclaration') {
      const declarations = Array.isArray(node.declarations) ? node.declarations : [];
      for (const item of declarations) {
        const declarator = asNode(item);
        if (declarator) walk(declarator, nextBlocks, String(node.kind ?? 'let'), nextConditional);
      }
      return;
    }
    if (node.type === 'VariableDeclarator' && patternNames(asNode(node.id)).includes(name)) {
      const init = asNode(node.init);
      if (declKind === 'var') {
        vars.push({
          start: node.start,
          binding: bindingFromInit(init),
          conditional: nextConditional,
          hasInit: init !== undefined
        });
      } else {
        const scope = nextBlocks[nextBlocks.length - 1] ?? fn;
        const inScope =
          scope === fn ||
          (containsPos(scope, at) &&
            !(
              (scope.type === 'ForOfStatement' || scope.type === 'ForInStatement') &&
              asNode(scope.right) !== undefined &&
              containsPos(asNode(scope.right)!, at)
            ));
        if (inScope) {
          const depth = nextBlocks.length;
          if (!best || depth >= best.depth) best = { depth, binding: bindingFromInit(init) };
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      const childBlocks =
        (node.type === 'ForOfStatement' || node.type === 'ForInStatement') && key === 'right' ? blocks : nextBlocks;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) walk(child, childBlocks, declKind, nextConditional);
        }
      } else {
        const child = asNode(value);
        if (child) walk(child, childBlocks, declKind, nextConditional);
      }
    }
  };
  walk(fn, [], undefined, false);
  if (best) return [best.binding];
  vars.sort((a, b) => a.start - b.start);
  const nested = usedInNestedFunction(fn, at);
  let sawVar = false;
  let definite: NameBinding | undefined;
  const maybes: NameBinding[] = [];
  for (const item of vars) {
    sawVar = true;
    if (!item.hasInit) continue;
    if (nested) {
      maybes.push(item.binding);
      continue;
    }
    if (item.start > at.start) continue;
    if (item.conditional) maybes.push(item.binding);
    else {
      definite = item.binding;
      maybes.length = 0;
    }
  }
  const found = [...(definite ? [definite] : []), ...maybes];
  if (found.length > 0) return found;
  if (sawVar) return [{ kind: 'opaque' }];
  return [];
}

function expandBindings(
  program: AstNode,
  fn: AstNode,
  found: NameBinding[],
  seen: Set<string>
): NameBinding[] {
  const out: NameBinding[] = [];
  for (const item of found) {
    if (item.kind !== 'alias') {
      out.push(item);
      continue;
    }
    const name = identName(item.node);
    if (!name || seen.has(name)) {
      out.push({ kind: 'opaque' });
      continue;
    }
    const owner = enclosingFunction(program, item.node) ?? fn;
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    const chain = functionChain(program, owner);
    let next: NameBinding[] = [];
    for (let i = chain.length - 1; i >= 0; i--) {
      next = lookupNamesInFunction(chain[i]!, name, item.node);
      if (next.length > 0) break;
    }
    if (next.length === 0) {
      const topFn = topLevelFunction(program, name);
      const topObj = topLevelObject(program, name);
      if (topFn) next = [{ kind: 'function', node: topFn }];
      else if (topObj) next = [{ kind: 'object', node: topObj }];
      else next = [{ kind: 'opaque' }];
    }
    out.push(...expandBindings(program, owner, next, nextSeen));
  }
  return out;
}

function resolveFns(program: AstNode, fn: AstNode, arg: AstNode | undefined): AstNode[] {
  if (!arg) return [];
  if (FUNCTION_TYPES.has(arg.type)) return [arg];
  const name = identName(arg);
  if (!name) return [];
  const chain = functionChain(program, fn);
  for (let i = chain.length - 1; i >= 0; i--) {
    const found = lookupNamesInFunction(chain[i]!, name, arg);
    if (found.length === 0) continue;
    return expandBindings(program, fn, found, new Set([name]))
      .filter((item): item is { kind: 'function'; node: AstNode } => item.kind === 'function')
      .map((item) => item.node);
  }
  const top = topLevelFunction(program, name);
  return top ? [top] : [];
}

function topLevelFunction(program: AstNode, name: string): AstNode | undefined {
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    const declaration =
      node?.type === 'ExportNamedDeclaration' ? asNode(node.declaration) ?? node : node;
    if (declaration?.type === 'FunctionDeclaration' && identName(asNode(declaration.id)) === name) return declaration;
    if (declaration?.type !== 'VariableDeclaration') continue;
    const declarations = Array.isArray(declaration.declarations) ? declaration.declarations : [];
    for (const item of declarations) {
      const declarator = asNode(item);
      if (identName(asNode(declarator?.id)) !== name) continue;
      const init = asNode(declarator?.init);
      if (init && FUNCTION_TYPES.has(init.type)) return init;
    }
  }
  return undefined;
}

function topLevelObject(program: AstNode, name: string): AstNode | undefined {
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    const declaration =
      node?.type === 'VariableDeclaration'
        ? node
        : node?.type === 'ExportNamedDeclaration'
          ? asNode(node.declaration)
          : undefined;
    if (declaration?.type !== 'VariableDeclaration') continue;
    const declarations = Array.isArray(declaration.declarations) ? declaration.declarations : [];
    for (const item of declarations) {
      const declarator = asNode(item);
      if (identName(asNode(declarator?.id)) !== name) continue;
      const init = asNode(declarator?.init);
      if (init?.type === 'ObjectExpression') return init;
    }
  }
  return undefined;
}

function functionChain(program: AstNode, target: AstNode): AstNode[] {
  let found: AstNode[] | undefined;
  const walk = (node: AstNode, stack: AstNode[]): void => {
    if (found) return;
    const next = FUNCTION_TYPES.has(node.type) ? [...stack, node] : stack;
    if (node === target) {
      found = next;
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) walk(child, next);
        }
      } else {
        const child = asNode(value);
        if (child) walk(child, next);
      }
    }
  };
  walk(program, []);
  return found ?? (FUNCTION_TYPES.has(target.type) ? [target] : []);
}

function objectsFromArg(program: AstNode, fn: AstNode, arg: AstNode | undefined): AstNode[] {
  const name = identName(arg);
  if (!name || !arg) return [];
  const chain = functionChain(program, fn);
  for (let i = chain.length - 1; i >= 0; i--) {
    const found = lookupNamesInFunction(chain[i]!, name, arg);
    if (found.length === 0) continue;
    return expandBindings(program, fn, found, new Set([name]))
      .filter((item): item is { kind: 'object'; node: AstNode } => item.kind === 'object')
      .map((item) => item.node);
  }
  const top = topLevelObject(program, name);
  return top ? [top] : [];
}

function visitKey(node: AstNode, self?: AstNode): string {
  return `${node.start}:${node.end}:${self?.start ?? -1}:${self?.end ?? -1}`;
}

function methodsInObject(object: AstNode | undefined, method: string, program: AstNode, fn: AstNode): AstNode[] {
  if (!object || object.type !== 'ObjectExpression') return [];
  const properties = Array.isArray(object.properties) ? object.properties : [];
  for (const item of properties) {
    const prop = asNode(item);
    if (!prop || prop.type !== 'Property' || prop.computed) continue;
    if (identName(asNode(prop.key)) !== method) continue;
    const value = asNode(prop.value);
    if (value && FUNCTION_TYPES.has(value.type)) return [value];
    const owner = object ? enclosingFunction(program, object) ?? fn : fn;
    return resolveFns(program, owner, value);
  }
  return [];
}

const DEFERRED_CALLS = new Set(['setTimeout', 'setInterval', 'queueMicrotask', 'requestAnimationFrame', 'setImmediate']);

function deferredCall(callee: AstNode | undefined): boolean {
  if (!callee) return false;
  if (callee.type === 'Identifier') return DEFERRED_CALLS.has(identName(callee) ?? '');
  if (callee.type !== 'MemberExpression') return false;
  const method = identName(asNode(callee.property)) ?? '';
  return PROMISE_METHODS.has(method) || DEFERRED_CALLS.has(method);
}

function resolveCalls(
  program: AstNode,
  fn: AstNode,
  callee: AstNode | undefined,
  self?: AstNode
): AstNode[] {
  const direct = resolveFns(program, fn, callee);
  if (direct.length > 0) return direct;
  if (callee?.type !== 'MemberExpression' || callee.computed) return [];
  const method = identName(asNode(callee.property));
  if (!method || PROMISE_METHODS.has(method)) return [];
  const object = asNode(callee.object);
  const found: AstNode[] = [];
  const add = (node: AstNode | undefined): void => {
    if (node && !found.includes(node)) found.push(node);
  };
  if (method === 'call' || method === 'apply') {
    for (const target of resolveFns(program, fn, object)) add(target);
  }
  if (object?.type === 'ThisExpression' && self) {
    for (const item of methodsInObject(self, method, program, fn)) add(item);
  } else {
    for (const item of objectsFromArg(program, fn, object)) {
      for (const resolved of methodsInObject(item, method, program, fn)) add(resolved);
    }
  }
  return found;
}

function resolveCallTargets(
  program: AstNode,
  fn: AstNode,
  callee: AstNode | undefined,
  self?: AstNode
): Array<{ node: AstNode; self?: AstNode }> {
  const direct = resolveFns(program, fn, callee);
  if (direct.length > 0) return direct.map((node) => ({ node }));
  if (callee?.type !== 'MemberExpression' || callee.computed) return [];
  const method = identName(asNode(callee.property));
  if (!method || PROMISE_METHODS.has(method)) return [];
  const object = asNode(callee.object);
  const found: Array<{ node: AstNode; self?: AstNode }> = [];
  const add = (node: AstNode | undefined, receiver?: AstNode): void => {
    if (!node) return;
    if (found.some((item) => item.node === node && item.self === receiver)) return;
    found.push(receiver ? { node, self: receiver } : { node });
  };
  if (method === 'call' || method === 'apply') {
    for (const target of resolveFns(program, fn, object)) add(target);
  }
  if (object?.type === 'ThisExpression' && self) {
    for (const item of methodsInObject(self, method, program, fn)) add(item, self);
  } else {
    for (const item of objectsFromArg(program, fn, object)) {
      for (const resolved of methodsInObject(item, method, program, fn)) add(resolved, item);
    }
  }
  return found;
}

function syncReachable(fn: AstNode, program: AstNode): AstNode[] {
  const found: AstNode[] = [];
  const seen = new Set<string>();
  const listed = new Set<AstNode>();
  const add = (node: AstNode, self?: AstNode): void => {
    const key = visitKey(node, self);
    if (seen.has(key)) return;
    seen.add(key);
    if (!listed.has(node)) {
      listed.add(node);
      found.push(node);
    }
    walkInvoked(node, (part) => {
      if (part.type !== 'CallExpression' && part.type !== 'NewExpression') return;
      const callee = asNode(part.callee);
      if (deferredCall(callee)) return;
      for (const resolved of resolveCallTargets(program, node, callee, self)) add(resolved.node, resolved.self);
      const args = Array.isArray(part.arguments) ? part.arguments : [];
      for (const item of args) {
        for (const arg of resolveFns(program, node, asNode(item))) add(arg);
      }
    });
  };
  add(fn);
  return found;
}

function walkInvoked(fn: AstNode, visit: (node: AstNode) => void): void {
  const walk = (node: AstNode): void => {
    if (node !== fn && FUNCTION_TYPES.has(node.type)) return;
    visit(node);
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child) walk(child);
        }
      } else {
        const child = asNode(value);
        if (child) walk(child);
      }
    }
  };
  walk(fn);
}

function promiseCallbacks(fn: AstNode, program: AstNode): AstNode[] {
  const found: AstNode[] = [];
  const seen = new Set<AstNode>();
  walkInvoked(fn, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    if (callee?.type !== 'MemberExpression' || !PROMISE_METHODS.has(identName(asNode(callee.property)) ?? '')) return;
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    for (const item of args) {
      for (const resolved of resolveFns(program, fn, asNode(item))) {
        if (seen.has(resolved)) continue;
        seen.add(resolved);
        found.push(resolved);
      }
    }
  });
  return found;
}

function loadReachable(fn: AstNode, program: AstNode): AstNode[] {
  const found: AstNode[] = [];
  const seen = new Set<string>();
  const listed = new Set<AstNode>();
  const add = (node: AstNode, self?: AstNode): void => {
    const key = visitKey(node, self);
    if (seen.has(key)) return;
    seen.add(key);
    if (!listed.has(node)) {
      listed.add(node);
      found.push(node);
    }
    for (const callback of promiseCallbacks(node, program)) add(callback);
    walkInvoked(node, (part) => {
      if (part.type !== 'CallExpression' && part.type !== 'NewExpression') return;
      const callee = asNode(part.callee);
      for (const resolved of resolveCallTargets(program, node, callee, self)) add(resolved.node, resolved.self);
      const args = Array.isArray(part.arguments) ? part.arguments : [];
      for (const item of args) {
        for (const arg of resolveFns(program, node, asNode(item))) add(arg);
      }
    });
  };
  add(fn);
  return found;
}

function containsNode(root: AstNode, node: AstNode): boolean {
  return root === node || (node.start >= root.start && node.end <= root.end);
}

function ownerFunction(root: AstNode, node: AstNode): AstNode {
  let owner = root;
  const walk = (current: AstNode, currentOwner: AstNode): boolean => {
    const nextOwner = FUNCTION_TYPES.has(current.type) ? current : currentOwner;
    if (current === node) {
      owner = nextOwner;
      return true;
    }
    for (const [key, value] of Object.entries(current)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          const child = asNode(item);
          if (child && walk(child, nextOwner)) return true;
        }
      } else {
        const child = asNode(value);
        if (child && walk(child, nextOwner)) return true;
      }
    }
    return false;
  };
  walk(root, root);
  return owner;
}

function compareNames(node: AstNode): { left: string | undefined; right: string | undefined; op: string } | undefined {
  if (node.type !== 'BinaryExpression') return undefined;
  const op = String(node.operator ?? '');
  if (op !== '===' && op !== '!==' && op !== '==' && op !== '!=') return undefined;
  return {
    left: identName(asNode(node.left)) ?? memberRoot(asNode(node.left)),
    right: identName(asNode(node.right)) ?? memberRoot(asNode(node.right)),
    op
  };
}

function tokenCompare(node: AstNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'UnaryExpression' && node.operator === '!') return tokenCompare(asNode(node.argument));
  if (node.type === 'LogicalExpression') {
    return tokenCompare(asNode(node.left)) || tokenCompare(asNode(node.right));
  }
  const names = compareNames(node);
  if (!names) return false;
  return Boolean((names.left && TOKEN_NAME.test(names.left)) || (names.right && TOKEN_NAME.test(names.right)));
}

function ownershipCompare(node: AstNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'UnaryExpression' && node.operator === '!') return ownershipCompare(asNode(node.argument));
  if (node.type === 'LogicalExpression') {
    return ownershipCompare(asNode(node.left)) || ownershipCompare(asNode(node.right));
  }
  const names = compareNames(node);
  if (!names?.left || !names.right) return false;
  return TOKEN_NAME.test(names.left) || TOKEN_NAME.test(names.right);
}

function matchSide(node: AstNode | undefined): 'consequent' | 'alternate' | undefined {
  if (!node) return undefined;
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    const inner = matchSide(asNode(node.argument));
    if (inner === 'consequent') return 'alternate';
    if (inner === 'alternate') return 'consequent';
    return undefined;
  }
  if (node.type === 'LogicalExpression' && node.operator === '&&') {
    return matchSide(asNode(node.left)) ?? matchSide(asNode(node.right));
  }
  const names = compareNames(node);
  if (!names?.left || !names.right) return undefined;
  if (!(TOKEN_NAME.test(names.left) || TOKEN_NAME.test(names.right))) return undefined;
  if (names.op === '===' || names.op === '==') return 'consequent';
  return 'alternate';
}

function branchExits(node: AstNode | undefined): boolean {
  if (!node) return false;
  let hit = false;
  walkAst(node, (part) => {
    if (part.type === 'ReturnStatement' || part.type === 'ThrowStatement') hit = true;
  });
  return hit;
}

function nodeContains(parent: AstNode, child: AstNode): boolean {
  if (parent === child) return true;
  let found = false;
  walkAst(parent, (node) => {
    if (node === child) found = true;
  });
  return found;
}

function inPromiseCallback(node: AstNode, callbacks: AstNode[]): boolean {
  return callbacks.some((cb) => node === cb || (node.start >= cb.start && node.end <= cb.end));
}

function mismatchExits(guard: AstNode): boolean {
  if (!ownershipCompare(asNode(guard.test))) return false;
  const match = matchSide(asNode(guard.test));
  if (!match) return false;
  const mismatch = match === 'consequent' ? 'alternate' : 'consequent';
  return branchExits(asNode(guard[mismatch]));
}

function cacheWrites(
  fn: AstNode,
  names: Set<string>,
  program: AstNode
): Array<{ write: AstNode; owner: AstNode; root: AstNode }> {
  const writes: Array<{ write: AstNode; owner: AstNode; root: AstNode }> = [];
  const seen = new Set<AstNode>();
  for (const root of loadReachable(fn, program)) {
    walkScoped(root, (node, _parent, isShadowed) => {
      if (seen.has(node)) return;
      if (node.type !== 'AssignmentExpression' && node.type !== 'UpdateExpression') return;
      const target = node.type === 'AssignmentExpression' ? asNode(node.left) : asNode(node.argument);
      const name = identName(target) ?? memberRoot(target);
      if (!name || !names.has(name) || TOKEN_NAME.test(name) || isShadowed(name)) return;
      seen.add(node);
      writes.push({ write: node, owner: ownerFunction(root, node), root });
    });
  }
  return writes;
}

function locallyProtected(owner: AstNode, node: AstNode, guards: AstNode[]): boolean {
  if (!containsNode(owner, node)) return false;
  return guards.some((guard) => {
    if (!containsNode(owner, guard) || !ownershipCompare(asNode(guard.test))) return false;
    const side = matchSide(asNode(guard.test));
    const branch = side ? asNode(guard[side]) : undefined;
    if (branch !== undefined && nodeContains(branch, node)) return true;
    return (
      mismatchExits(guard) &&
      guard.end <= node.start &&
      ownerFunction(owner, guard) === ownerFunction(owner, node)
    );
  });
}

function callSites(
  target: AstNode,
  program: AstNode,
  load: AstNode
): Array<{ node: AstNode; owner: AstNode; root: AstNode }> {
  const sites: Array<{ node: AstNode; owner: AstNode; root: AstNode }> = [];
  for (const root of loadReachable(load, program)) {
    walkInvoked(root, (node) => {
      if (node.type !== 'CallExpression') return;
      if (!resolveCalls(program, root, asNode(node.callee)).includes(target)) return;
      sites.push({ node, owner: ownerFunction(root, node), root });
    });
  }
  return sites;
}

function writeProtected(
  write: { write: AstNode; owner: AstNode; root: AstNode },
  guards: AstNode[],
  callbacks: Set<AstNode>,
  program: AstNode,
  load: AstNode,
  seen: Set<AstNode>
): boolean {
  if (locallyProtected(write.root, write.write, guards) || locallyProtected(write.owner, write.write, guards)) return true;
  if (write.owner === load || callbacks.has(write.owner) || seen.has(write.owner)) return false;
  seen.add(write.owner);
  const sites = callSites(write.owner, program, load);
  if (sites.length === 0) return false;
  return sites.every((site) =>
    writeProtected({ write: site.node, owner: site.owner, root: site.root }, guards, callbacks, program, load, seen)
  );
}

function hasLoadTokenGuard(fn: AstNode, names: Set<string>, program: AstNode): boolean {
  const ends = awaitCompletions(fn);
  const reachable = loadReachable(fn, program);
  const callbacks = reachable.flatMap((root) => promiseCallbacks(root, program));
  if (ends.length === 0 && callbacks.length === 0) return false;
  const after = ends.length > 0 ? Math.min(...ends) : Number.POSITIVE_INFINITY;
  const guards: AstNode[] = [];
  for (const root of reachable) {
    walkInvoked(root, (node) => {
      if (root === fn && node.start < after && !inPromiseCallback(node, callbacks)) return;
      if (node.type === 'IfStatement' && tokenCompare(asNode(node.test))) guards.push(node);
    });
  }
  const writes = cacheWrites(fn, names, program);
  if (writes.length === 0) return false;
  const callbackSet = new Set(callbacks);
  return writes.every((write) => writeProtected(write, guards, callbackSet, program, fn, new Set()));
}

function findNavigateSites(files: ParsedFile[]): Array<{ file: string; line: number }> {
  const sites: Array<{ file: string; line: number }> = [];
  for (const file of files) {
    for (const program of file.programs) {
      const gotos = importedLocals(program, '$app/navigation', 'goto');
      gotos.add('goto');
      const invalidates = importedLocals(program, '$app/navigation', 'invalidate');
      invalidates.add('invalidate');
      invalidates.add('invalidateAll');
      walkAst(program, (node) => {
        if (node.type !== 'CallExpression') return;
        const name = calleeName(asNode(node.callee));
        if (name && (gotos.has(name) || invalidates.has(name) || name === 'invalidateAll')) {
          sites.push({ file: file.file, line: lineOf(file, node) });
        }
      });
    }
    if (file.template) {
      walkAst(file.template, (node) => {
        if (node.type === 'RegularElement' && node.name === 'a') {
          sites.push({ file: file.file, line: lineOf(file, node) });
        }
      });
    }
  }
  return sites;
}

function catchWrites(body: AstNode, names: Set<string>): Set<string> {
  const rolled = new Set<string>();
  walkAst(body, (part) => {
    if (part.type === 'AssignmentExpression' || part.type === 'UpdateExpression') {
      const target = part.type === 'AssignmentExpression' ? asNode(part.left) : asNode(part.argument);
      const root = identName(target) ?? memberRoot(target);
      if (root && names.has(root.replace(/^\$/, ''))) rolled.add(root.replace(/^\$/, ''));
    }
    if (part.type === 'CallExpression') {
      const callee = asNode(part.callee);
      if (callee?.type === 'MemberExpression' && !callee.computed) {
        const object = identName(asNode(callee.object));
        const method = identName(asNode(callee.property));
        if (object && names.has(object) && (method === 'set' || method === 'update')) rolled.add(object);
      }
    }
  });
  return rolled;
}

function callsHelper(
  program: AstNode,
  root: AstNode,
  call: AstNode,
  helper: AstNode,
  self?: AstNode
): boolean {
  if (resolveCalls(program, root, asNode(call.callee), self).includes(helper)) return true;
  const args = Array.isArray(call.arguments) ? call.arguments : [];
  return args.some((item) => resolveFns(program, root, asNode(item)).includes(helper));
}

function helperInvokedAfter(
  fn: AstNode,
  helper: AstNode,
  program: AstNode,
  after: number,
  deferred: boolean
): boolean {
  const seen = new Set<string>();
  const queue: Array<{ node: AstNode; gated: boolean; self?: AstNode }> = [{ node: fn, gated: true }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const key = visitKey(current.node, current.self);
    if (!current.gated && seen.has(key)) continue;
    if (!current.gated) seen.add(key);
    let hit = false;
    walkInvoked(current.node, (part) => {
      if (hit || (part.type !== 'CallExpression' && part.type !== 'NewExpression')) return;
      if (current.gated && part.start < after) return;
      if (part.type === 'CallExpression' && callsHelper(program, current.node, part, helper, current.self)) {
        hit = true;
        return;
      }
      const callee = asNode(part.callee);
      if (deferred || !deferredCall(callee)) {
        for (const next of resolveCallTargets(program, current.node, callee, current.self)) {
          if (next.node === helper) hit = true;
          queue.push(next.self ? { node: next.node, gated: false, self: next.self } : { node: next.node, gated: false });
        }
      }
      const args = Array.isArray(part.arguments) ? part.arguments : [];
      for (const item of args) {
        for (const arg of resolveFns(program, current.node, asNode(item))) {
          if (arg === helper) hit = true;
          queue.push({ node: arg, gated: false });
        }
      }
    });
    if (hit) return true;
  }
  return false;
}

function helperCalledAfter(fn: AstNode, helper: AstNode, program: AstNode, after: number): boolean {
  return helperInvokedAfter(fn, helper, program, after, true);
}

function cellWriteNodes(fn: AstNode, names: Set<string>, program: AstNode): AstNode[] {
  const awaits = awaitStarts(fn);
  const after = awaits.length > 0 ? Math.min(...awaits) : fn.start;
  const writes: AstNode[] = [];
  for (const root of loadReachable(fn, program)) {
    if (root !== fn && !helperCalledAfter(fn, root, program, after)) continue;
    walkInvoked(root, (part) => {
      if (root === fn && part.start < after) return;
      if (part.type === 'AssignmentExpression' || part.type === 'UpdateExpression') {
        const target = part.type === 'AssignmentExpression' ? asNode(part.left) : asNode(part.argument);
        const cell = identName(target) ?? memberRoot(target);
        if (cell && names.has(cell.replace(/^\$/, ''))) writes.push(part);
      }
      if (part.type === 'CallExpression') {
        const callee = asNode(part.callee);
        if (callee?.type === 'MemberExpression' && !callee.computed) {
          const object = identName(asNode(callee.object));
          const method = identName(asNode(callee.property));
          if (object && names.has(object) && (method === 'set' || method === 'update')) writes.push(part);
        }
      }
    });
  }
  return writes;
}

function ownerOfWrite(fn: AstNode, write: AstNode, program: AstNode): AstNode {
  for (const root of loadReachable(fn, program)) {
    if (containsNode(root, write)) return ownerFunction(root, write);
  }
  return ownerFunction(fn, write);
}

function invokedBefore(owner: AstNode, helper: AstNode, program: AstNode, end: number): boolean {
  return !helperInvokedAfter(owner, helper, program, end, false);
}

function hasCompensation(fn: AstNode, cells: string[], program: AstNode): boolean {
  if (cells.length === 0) return false;
  const names = new Set(cells);
  const writes = cellWriteNodes(fn, names, program);
  if (writes.length === 0) return false;
  let found = false;
  walkAst(fn, (node) => {
    if (found || node.type !== 'TryStatement') return;
    const handler = asNode(node.handler);
    const body = asNode(handler?.body);
    if (!body) return;
    const owner = ownerFunction(fn, node);
    const sync = new Set(syncReachable(owner, program));
    if (!writes.every((write) => sync.has(ownerOfWrite(fn, write, program)))) return;
    const rolled = catchWrites(body, names);
    if (!cells.every((name) => rolled.has(name))) return;
    if (
      !writes.every((write) => {
        const writeOwner = ownerOfWrite(fn, write, program);
        if (writeOwner === owner) return write.start < node.end;
        return invokedBefore(owner, writeOwner, program, node.end);
      })
    )
      return;
    if (!writes.some((write) => write.start < body.start)) return;
    found = true;
  });
  return found;
}

function writtenCellsAfterAwait(fn: AstNode, names: Set<string>): string[] {
  const awaits = awaitStarts(fn);
  if (awaits.length === 0 && !fn.async) return [];
  const after = awaits.length > 0 ? Math.min(...awaits) : fn.start;
  const written = new Set<string>();
  walkAst(fn, (part) => {
    if (part.start < after) return;
    if (part.type === 'AssignmentExpression' || part.type === 'UpdateExpression') {
      const target = part.type === 'AssignmentExpression' ? asNode(part.left) : asNode(part.argument);
      const root = identName(target) ?? memberRoot(target);
      if (root && names.has(root.replace(/^\$/, ''))) written.add(root.replace(/^\$/, ''));
    }
    if (part.type === 'CallExpression') {
      const callee = asNode(part.callee);
      if (callee?.type === 'MemberExpression' && !callee.computed) {
        const object = identName(asNode(callee.object));
        const method = identName(asNode(callee.property));
        if (object && names.has(object) && (method === 'set' || method === 'update')) written.add(object);
      }
    }
  });
  return [...written];
}

type CrossEdit = {
  parent: ParsedFile;
  child: ParsedFile;
  prop: string;
  cells: string[];
  line: number;
};

function importedCellLocals(file: ParsedFile, files: ParsedFile[], cells: CellIr[]): Map<string, CellIr> {
  const found = new Map<string, CellIr>();
  for (const program of file.programs) {
    for (const binding of importBindings(program)) {
      if (isExternalSource(binding.source) || binding.source.startsWith('$')) continue;
      const target = resolveLocalFile(file.abs, binding.source, files);
      if (!target) continue;
      const exported = binding.imported === 'default' ? binding.local : binding.imported;
      const cell = cells.find((item) => item.file === target.file && (item.name === exported || item.name === binding.local));
      if (cell) found.set(binding.local, cell);
    }
  }
  return found;
}

function collectCrossFileEdits(files: ParsedFile[]): CrossEdit[] {
  const byAbs = files;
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
      const child = resolveLocalFile(parent.abs, binding.source, byAbs);
      if (!child) return;
      const attrs = Array.isArray(node.attributes) ? node.attributes : [];
      for (const item of attrs) {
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
        if (!expr && attr.value === true) continue;
        const fn =
          expr && FUNCTION_TYPES.has(expr.type)
            ? expr
            : expr?.type === 'Identifier'
              ? functionNamedInFile(parent, identName(expr) ?? '')
              : undefined;
        if (!fn) continue;
        const cells = [...parentStates].filter((cell) => writesName(fn, cell));
        if (cells.length === 0) continue;
        edits.push({ parent, child, prop: attr.name, cells, line: lineOf(parent, attr) });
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
      const fn = enclosingFunction(program, node);
      hit = { async: isAsyncFn(fn) || awaitStarts(fn ?? node).length > 0, line: lineOf(child, node), ...(fn ? { fn } : {}) };
    });
    if (hit) return hit;
  }
  return undefined;
}

export function extractAppModel(files: ParsedFile[], bounds: Bounds = DEFAULT_BOUNDS): AppModel {
  const components: ComponentIr[] = [];
  const cells: CellIr[] = [];
  const flows: Flow[] = [];
  const cellMap = new Map<string, CellIr>();

  const addCell = (file: ParsedFile, name: string, kind: CellKind, line: number): CellIr => {
    const id = cellId(file.file, name);
    const existing = cellMap.get(id);
    if (existing) return existing;
    const cell: CellIr = { id, kind, file: file.file, name, writers: [] };
    cellMap.set(id, cell);
    cells.push(cell);
    void line;
    return cell;
  };

  for (const file of files) {
    if (file.abs.endsWith('.svelte') || file.programs.length > 0) {
      components.push({
        id: componentId(file.file),
        file: file.file,
        line: 1,
        mounted: `${componentId(file.file)}_mounted`
      });
    }
    for (const program of file.programs) {
      walkAst(program, (node) => {
        if (node.type !== 'VariableDeclarator') return;
        const initName = runeName(asNode(node.init));
        if (initName === '$state' || initName === '$state.raw') {
          for (const name of patternNames(asNode(node.id))) addCell(file, name, 'state', lineOf(file, node));
        }
        const call = asNode(node.init)?.type === 'CallExpression' ? calleeName(asNode(asNode(node.init)?.callee)) : undefined;
        if (call === 'writable' || call === 'readable') {
          for (const name of patternNames(asNode(node.id))) addCell(file, name, 'store', lineOf(file, node));
        }
      });
      for (const name of collectContextNames(program)) addCell(file, name, 'context', 1);
    }
  }

  const crossEdits = collectCrossFileEdits(files);

  for (const file of files) {
    const imports = file.programs.flatMap((program) => importBindings(program));
    const program = file.programs[0];

    const considerLifecycle = (
      site: LifecycleSiteKind,
      node: AstNode,
      fn: AstNode | undefined,
      scope: AstNode | undefined
    ): void => {
      if (!fn || !scope) return;
      const starts = collectAsyncStarts(file, scope, fn, files, imports);
      const asyncish =
        starts.length > 0 || hasPromiseAsync(fn, scope) || hasTimerAsync(fn, scope) || starts.some((item) => item.kind !== 'direct');
      if (!asyncish && starts.length === 0) return;
      if (starts.length === 0) return;
      flows.push({
        kind: 'lifecycle-async',
        id: `${file.file}:${lineOf(file, node)}:${site}`,
        component: componentId(file.file),
        file: file.file,
        line: lineOf(file, node),
        site,
        asyncStarts: starts,
        cancelGate: hasCancelGuard(fn, scope)
      });
    };

    for (const scope of file.programs) {
      const onMounts = importedLocals(scope, 'svelte', 'onMount');
      onMounts.add('onMount');
      walkAst(scope, (node) => {
        if (node.type !== 'CallExpression') return;
        if (effectCallee(node)) {
          const args = Array.isArray(node.arguments) ? node.arguments : [];
          considerLifecycle('effect', node, functionFromArg(scope, asNode(args[0])), scope);
        }
        const name = calleeName(asNode(node.callee));
        if (name && onMounts.has(name)) {
          const args = Array.isArray(node.arguments) ? node.arguments : [];
          considerLifecycle('onmount', node, functionFromArg(scope, asNode(args[0])), scope);
        }
      });
    }

    if (file.template && program) {
      walkAst(file.template, (node) => {
        if (node.type !== 'AttachTag') return;
        const expr = asNode(node.expression);
        for (const body of attachmentBodies(file, expr)) {
          considerLifecycle('attach', expr ?? node, body, program);
        }
      });
    }

    const fileCells = cells.filter((cell) => cell.file === file.file);
    const bindNames = templateBindNames(file);
    for (const scope of file.programs) {
      const states = collectStateNames(scope);
      const stores = collectStoreNames(scope);
      const contexts = collectContextNames(scope);
      const importedCells = importedCellLocals(file, files, cells);
      const names = new Set([
        ...states,
        ...stores,
        ...contexts,
        ...fileCells.map((cell) => cell.name),
        ...importedCells.keys()
      ]);
      const cellRef = (name: string): { id: string; kind: CellKind } => {
        const imported = importedCells.get(name);
        if (imported) return { id: imported.id, kind: imported.kind };
        const local = cellMap.get(cellId(file.file, name));
        return { id: local?.id ?? cellId(file.file, name), kind: local?.kind ?? 'state' };
      };

      const editWritersFor = (cell: string): StaleWriteFlow['editWriters'] => {
        const writers: StaleWriteFlow['editWriters'] = [];
        const shared = cellRef(cell).kind !== 'state';
        if (bindNames.has(cell)) writers.push({ file: file.file, line: 1, name: 'bind' });
        walkAst(scope, (node) => {
          if (node.type !== 'VariableDeclarator' && node.type !== 'FunctionDeclaration') return;
          let fname: string | undefined;
          let fn: AstNode | undefined;
          if (node.type === 'FunctionDeclaration') {
            fname = identName(asNode(node.id));
            fn = node;
          } else {
            fname = identName(asNode(node.id));
            const init = asNode(node.init);
            if (init && FUNCTION_TYPES.has(init.type)) fn = init;
          }
          if (!fn || fn.async) return;
          if (!writesName(fn, cell)) return;
          const namedEdit = Boolean(fname && (EDIT_HANDLER.test(fname) || /Change$/i.test(fname)));
          if (!namedEdit && !bindNames.has(cell) && !shared) return;
          writers.push({ file: file.file, line: lineOf(file, node), ...(fname ? { name: fname } : {}) });
        });
        for (const edit of crossEdits) {
          if (edit.parent.file !== file.file || !edit.cells.includes(cell)) continue;
          writers.push({ file: file.file, line: edit.line, name: edit.prop, crossFile: true });
        }
        return writers;
      };

      const considerAsyncWriter = (fn: AstNode, site: AstNode, fname: string | undefined): void => {
        if (!isAsyncFn(fn) && awaitStarts(fn).length === 0) return;
        for (const cell of names) {
          if (!writesAfterAwait(fn, cell)) continue;
          const editWriters = editWritersFor(cell);
          const crossAsync = crossEdits.filter((edit) => edit.parent.file === file.file && edit.cells.includes(cell));
          if (editWriters.length === 0 && crossAsync.length === 0) continue;
          const awaits = awaitStarts(fn);
          const after = awaits.length > 0 ? Math.min(...awaits) : fn.start;
          const optOut = nearbyOptOut(file, site) || nearbyOptOut(file, fn);
          const ref = cellRef(cell);
          const flow: StaleWriteFlow = {
            kind: 'stale-write',
            id: `${file.file}:${lineOf(file, site)}:${cell}`,
            cell: ref.id,
            file: file.file,
            line: lineOf(file, site),
            asyncWriter: { file: file.file, line: lineOf(file, site), ...(fname ? { name: fname } : {}) },
            editWriters,
            hasGenerationGuard: hasOwnershipGuardAfter(fn, after),
            optOutLastWriteWins: optOut
          };
          flows.push(flow);
          const ir = cellMap.get(ref.id);
          if (ir) {
            ir.writers.push({ file: file.file, line: lineOf(file, site), kind: 'async', ...(fname ? { name: fname } : {}) });
            for (const writer of editWriters) {
              ir.writers.push({
                file: writer.file,
                line: writer.line,
                kind: 'edit',
                ...(writer.name ? { name: writer.name } : {})
              });
            }
          }
        }
      };

      walkAst(scope, (node) => {
        if (node.type === 'FunctionDeclaration' && (node.async || awaitStarts(node).length > 0)) {
          considerAsyncWriter(node, node, identName(asNode(node.id)));
          return;
        }
        if (node.type !== 'VariableDeclarator') return;
        const init = asNode(node.init);
        if (init && FUNCTION_TYPES.has(init.type) && (init.async || awaitStarts(init).length > 0)) {
          considerAsyncWriter(init, node, identName(asNode(node.id)));
        }
      });

      const halfNames = new Set([...states, ...stores]);
      walkAst(scope, (node) => {
        let fn: AstNode | undefined;
        let site: AstNode | undefined;
        let fname: string | undefined;
        if (node.type === 'FunctionDeclaration') {
          fn = node;
          site = node;
          fname = identName(asNode(node.id));
        } else if (node.type === 'VariableDeclarator') {
          const init = asNode(node.init);
          if (init && FUNCTION_TYPES.has(init.type)) {
            fn = init;
            site = node;
            fname = identName(asNode(node.id));
          }
        }
        if (!fn || !site) return;
        const written = writtenCellsAfterAwait(fn, halfNames);
        if (written.length < 2) return;
        if (hasCompensation(fn, written, scope)) return;
        flows.push({
          kind: 'form-half-apply',
          id: `${file.file}:${lineOf(file, site)}:form`,
          file: file.file,
          line: lineOf(file, site),
          cells: written.map((name) => cellId(file.file, name)),
          writer: { file: file.file, line: lineOf(file, site), ...(fname ? { name: fname } : {}) }
        });
      });
    }
  }

  for (const edit of crossEdits) {
    const call = childCallsProp(edit.child, edit.prop);
    if (!call) continue;
    for (const cell of edit.cells) {
      const existing = flows.find(
        (flow) => flow.kind === 'stale-write' && flow.cell === cellId(edit.parent.file, cell) && flow.file === edit.parent.file
      );
      if (existing && existing.kind === 'stale-write') {
        if (!existing.editWriters.some((writer) => writer.crossFile && writer.name === edit.prop)) {
          existing.editWriters.push({ file: edit.parent.file, line: edit.line, name: edit.prop, crossFile: true });
        }
        continue;
      }
      if (!call.async) {
        continue;
      }
      const childFn = call.fn;
      const awaits = childFn ? awaitStarts(childFn) : [];
      const after = childFn && awaits.length > 0 ? Math.min(...awaits) : (childFn?.start ?? 0);
      flows.push({
        kind: 'stale-write',
        id: `${edit.parent.file}:${edit.line}:${cell}:cross`,
        cell: cellId(edit.parent.file, cell),
        file: edit.parent.file,
        line: edit.line,
        asyncWriter: { file: edit.child.file, line: call.line, name: edit.prop },
        editWriters: [{ file: edit.parent.file, line: edit.line, name: edit.prop, crossFile: true }],
        hasGenerationGuard: childFn ? hasOwnershipGuardAfter(childFn, after) : false,
        optOutLastWriteWins: nearbyOptOut(edit.parent, { type: 'Identifier', start: 0, end: 0, name: cell }) ||
          LAST_WRITE_WINS.test(edit.parent.source) ||
          LAST_WRITE_WINS.test(edit.child.source)
      });
    }
  }

  const navigateSites = findNavigateSites(files);
  for (const file of files) {
    if (!isLoadFile(file)) continue;
    for (const program of file.programs) {
      const mutable = moduleMutableNames(program);
      for (const fn of loadFunctions(program)) {
        if (!loadUsesModuleCache(fn, mutable, program)) continue;
        const sites = navigateSites.length > 0 ? navigateSites : [{ file: file.file, line: lineOf(file, fn) }];
        flows.push({
          kind: 'stale-nav',
          id: `${file.file}:${lineOf(file, fn)}:nav`,
          file: file.file,
          line: lineOf(file, fn),
          loadSite: { file: file.file, line: lineOf(file, fn) },
          navigateSites: sites,
          hasTokenGuard: hasLoadTokenGuard(fn, mutable, program)
        });
      }
    }
  }

  return { bounds, components, cells, flows };
}

export function slicesOf(model: AppModel): FlowSlice[] {
  return model.flows
    .filter((flow) => !(flow.kind === 'stale-write' && flow.optOutLastWriteWins))
    .map((flow) => ({ ...flow, bounds: model.bounds }));
}
