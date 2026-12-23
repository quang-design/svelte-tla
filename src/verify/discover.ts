import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'svelte/compiler';

export type AstNode = {
  type: string;
  start: number;
  end: number;
  loc?: { start: { line: number; column: number }; end: { line: number; column: number } };
  [key: string]: unknown;
};

export type ParsedFile = {
  file: string;
  abs: string;
  source: string;
  lineOffset: number;
  astOffset: number;
  programs: AstNode[];
  template?: AstNode;
};

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.svelte-kit', 'coverage', '.cache']);
const SCRIPT_EXT = /\.(svelte\.ts|svelte\.js|ts|js)$/;
const SVELTE_HINT = /\$state\b|\$derived\b|\$effect\b|\bonMount\b|\bcreateSubscriber\b|from\s+['"]svelte(?:\/[^'"]*)?['"]/;
const KIT_FILE =
  /(?:^|\/)(?:\+(?:page|layout)(?:\.server)?|\+server|hooks\.server)\.(?:svelte|[cm]?[jt]s)$/;

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function walkFiles(dir: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(path, acc);
    else if (entry.name.endsWith('.svelte') || SCRIPT_EXT.test(entry.name) || isKitRouteFile(entry.name)) acc.push(path);
  }
  return acc;
}

function isNode(value: unknown): value is AstNode {
  return Boolean(value) && typeof value === 'object' && typeof (value as AstNode).type === 'string';
}

export function childNodes(node: AstNode): AstNode[] {
  const out: AstNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'range' || key === 'parent') continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) out.push(item);
    } else if (isNode(value)) {
      out.push(value);
    }
  }
  return out;
}

export function walkAst(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  for (const child of childNodes(node)) walkAst(child, visit);
}

function programsFromAst(ast: { instance?: { content?: unknown } | null; module?: { content?: unknown } | null }): AstNode[] {
  const programs: AstNode[] = [];
  if (isNode(ast.instance?.content)) programs.push(ast.instance.content);
  if (isNode(ast.module?.content)) programs.push(ast.module.content);
  return programs;
}

function parseComponent(source: string, filename: string): { programs: AstNode[]; template?: AstNode } {
  const ast = parse(source, { modern: true, filename }) as {
    instance?: { content?: unknown } | null;
    module?: { content?: unknown } | null;
    fragment?: unknown;
  };
  const out: { programs: AstNode[]; template?: AstNode } = { programs: programsFromAst(ast) };
  if (isNode(ast.fragment)) out.template = ast.fragment;
  return out;
}

function wrapModule(source: string, filename: string): { wrapped: string; lineOffset: number; astOffset: number } {
  const ts = filename.endsWith('.ts') || filename.endsWith('.svelte.ts');
  const open = ts ? '<script module lang="ts">' : '<script module>';
  return { wrapped: `${open}\n${source}\n</script>`, lineOffset: 1, astOffset: open.length + 1 };
}

export function isKitRouteFile(path: string): boolean {
  return KIT_FILE.test(path.replaceAll('\\', '/'));
}

function parseSource(
  abs: string,
  source: string
): { programs: AstNode[]; lineOffset: number; astOffset: number; template?: AstNode } | undefined {
  try {
    if (abs.endsWith('.svelte')) {
      const parsed = parseComponent(source, abs);
      return { programs: parsed.programs, lineOffset: 0, astOffset: 0, ...(parsed.template ? { template: parsed.template } : {}) };
    }
    if (!SCRIPT_EXT.test(abs)) return undefined;
    if (
      !abs.endsWith('.svelte.ts') &&
      !abs.endsWith('.svelte.js') &&
      !isKitRouteFile(abs) &&
      !SVELTE_HINT.test(source)
    ) {
      return undefined;
    }
    const { wrapped, lineOffset, astOffset } = wrapModule(source, abs);
    const parsed = parseComponent(wrapped, abs);
    return { programs: parsed.programs, lineOffset, astOffset };
  } catch {
    return undefined;
  }
}

export function discoverRepo(root: string): ParsedFile[] {
  if (!isDirectory(root)) return [];
  const found: ParsedFile[] = [];
  for (const abs of walkFiles(root)) {
    try {
      let source = '';
      try {
        source = readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      const parsed = parseSource(abs, source);
      if (!parsed) continue;
      if (parsed.programs.length === 0 && !abs.endsWith('.svelte')) continue;
      found.push({
        file: relative(root, abs) || abs,
        abs,
        source,
        lineOffset: parsed.lineOffset,
        astOffset: parsed.astOffset,
        programs: parsed.programs,
        ...(parsed.template ? { template: parsed.template } : {})
      });
    } catch {
      continue;
    }
  }
  return found;
}

export function positionOf(node: AstNode, lineOffset: number): { line: number; column?: number } {
  const line = Math.max(1, (node.loc?.start.line ?? 1) - lineOffset);
  if (!node.loc) return { line };
  return { line, column: node.loc.start.column + 1 };
}
