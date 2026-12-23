import { walkAst, type AstNode } from './discover.ts';

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const HOST_ROOTS = new Set([
  'window',
  'document',
  'navigator',
  'globalThis',
  'self',
  'anime',
  'performance',
  'location',
  'history',
  'localStorage',
  'sessionStorage'
]);
const HOST_CTORS = new Set([
  'IntersectionObserver',
  'ResizeObserver',
  'MutationObserver',
  'AbortController',
  'AudioContext',
  'Event',
  'CustomEvent',
  'URL',
  'URLSearchParams',
  'FormData',
  'Headers',
  'Request',
  'Response'
]);
const WORD_UNARY = new Set(['typeof', 'void', 'delete']);
const HOST_METHODS = new Set([
  'querySelector',
  'querySelectorAll',
  'observe',
  'disconnect',
  'remove',
  'addEventListener',
  'removeEventListener',
  'getBoundingClientRect',
  'getContext',
  'matchMedia',
  'createAnalyser',
  'createMediaStreamSource',
  'connect',
  'getByteFrequencyData'
]);
const CALLBACK_METHODS = new Set(['map', 'filter', 'forEach', 'find', 'some', 'every', 'flatMap', 'reduce']);

export type PrintCtx = {
  nodeParam?: string;
  awaitValue: string;
  editValue: string;
  maxGen: number;
  stores: Set<string>;
  abortFlag?: string;
  imports?: Set<string>;
};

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

function methodName(node: AstNode | undefined): string | undefined {
  if (!node || node.type !== 'MemberExpression' || node.computed) return undefined;
  return identName(asNode(node.property));
}

function rootName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (
    node.type === 'TSAsExpression' ||
    node.type === 'TSTypeAssertion' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'ParenthesizedExpression'
  ) {
    return rootName(asNode(node.expression));
  }
  if (node.type === 'Identifier') return identName(node);
  if (node.type === 'MemberExpression' || node.type === 'CallExpression' || node.type === 'NewExpression') {
    return rootName(asNode(node.callee) ?? asNode(node.object));
  }
  if (node.type === 'ChainExpression') return rootName(asNode(node.expression));
  return undefined;
}

function isHostNode(node: AstNode | undefined): boolean {
  const root = rootName(node);
  return Boolean(root && (HOST_ROOTS.has(root) || HOST_CTORS.has(root)));
}

function isImportNode(node: AstNode | undefined, ctx: PrintCtx): boolean {
  const root = rootName(node);
  return Boolean(root && ctx.imports?.has(root));
}

function opaqueHost(node: AstNode | undefined): string {
  if (!node) return '0';
  if (node.type === 'MemberExpression' && !node.computed && identName(asNode(node.property)) === 'matches') return 'false';
  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    const name = calleeName(asNode(node.callee));
    if (name === 'matchMedia' || name?.endsWith('.matchMedia')) return '{ matches: false }';
  }
  return '0';
}

export function printExpr(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) return 'undefined';
  if (
    node.type === 'TSAsExpression' ||
    node.type === 'TSTypeAssertion' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'ParenthesizedExpression'
  ) {
    return printExpr(asNode(node.expression), ctx);
  }
  if (node.type === 'Identifier') {
    const name = String(node.name);
    if (HOST_ROOTS.has(name) || HOST_CTORS.has(name) || ctx.imports?.has(name)) return '0';
    return name;
  }
  if (node.type === 'Literal') {
    if (typeof node.value === 'string') return JSON.stringify(node.value);
    if (node.value === null) return 'null';
    if (typeof node.value === 'boolean' || typeof node.value === 'number') return String(node.value);
    return 'undefined';
  }
  if (node.type === 'UnaryExpression') {
    const argument = printExpr(asNode(node.argument), ctx);
    if (node.prefix === false) return `${argument}${node.operator}`;
    const op = String(node.operator ?? '');
    return WORD_UNARY.has(op) ? `${op} ${argument}` : `${op}${argument}`;
  }
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    return `(${printExpr(asNode(node.left), ctx)} ${node.operator} ${printExpr(asNode(node.right), ctx)})`;
  }
  if (node.type === 'ConditionalExpression') {
    return `(${printExpr(asNode(node.test), ctx)} ? ${printExpr(asNode(node.consequent), ctx)} : ${printExpr(asNode(node.alternate), ctx)})`;
  }
  if (node.type === 'MemberExpression' || node.type === 'ChainExpression') {
    const target = node.type === 'ChainExpression' ? asNode(node.expression) : node;
    if (!target) return 'undefined';
    if (target.type !== 'MemberExpression') return printExpr(target, ctx);
    if (isHostNode(target)) return opaqueHost(target);
    if (isImportNode(target, ctx)) return JSON.stringify(identName(asNode(target.property)) ?? 'import');
    const object = asNode(target.object);
    const prop = target.computed ? printExpr(asNode(target.property), ctx) : (identName(asNode(target.property)) ?? printExpr(asNode(target.property), ctx));
    if (ctx.nodeParam && identName(object) === ctx.nodeParam && !target.computed) return String(prop);
    if (ctx.abortFlag && !target.computed && prop === 'aborted') return ctx.abortFlag;
    if (target.computed) return `${printExpr(object, ctx)}[${prop}]`;
    return `${printExpr(object, ctx)}.${prop}`;
  }
  if (node.type === 'AwaitExpression') return ctx.awaitValue;
  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    const callee = asNode(node.callee);
    const name = calleeName(callee);
    const method = methodName(callee);
    if (
      isHostNode(node) ||
      (name !== undefined && HOST_METHODS.has(name)) ||
      (method !== undefined && HOST_METHODS.has(method)) ||
      (name !== undefined && HOST_CTORS.has(name))
    ) {
      return opaqueHost(node);
    }
    if (
      name === 'fetch' ||
      name === 'text' ||
      name === 'json' ||
      name === 'getUserMedia' ||
      name?.endsWith('.text') ||
      name?.endsWith('.json') ||
      name?.endsWith('.getUserMedia')
    ) {
      return ctx.awaitValue;
    }
    if (name === 'setTimeout' || name === 'setInterval' || name === 'requestAnimationFrame' || name === 'queueMicrotask') {
      return '1';
    }
    if (node.type === 'NewExpression' && identName(callee) === 'Promise') return ctx.awaitValue;
    const args = (Array.isArray(node.arguments) ? node.arguments : []).map((item) => printExpr(asNode(item), ctx));
    if (node.type === 'NewExpression') return 'undefined';
    if (method && CALLBACK_METHODS.has(method)) return method === 'forEach' ? 'undefined' : '[]';
    const printedCallee = printExpr(callee, ctx);
    if (printedCallee === '0' || printedCallee === 'undefined') return '0';
    return `${printedCallee}(${args.join(', ')})`;
  }
  if (node.type === 'AssignmentExpression') {
    return `${printTarget(asNode(node.left), ctx)} = ${printExpr(asNode(node.right), ctx)}`;
  }
  if (node.type === 'UpdateExpression') {
    const target = printTarget(asNode(node.argument), ctx);
    const op = node.operator === '--' ? '-' : '+';
    return `${target} = ${target} ${op} 1`;
  }
  if (node.type === 'TemplateLiteral') {
    const quasis = Array.isArray(node.quasis) ? node.quasis : [];
    const exprs = Array.isArray(node.expressions) ? node.expressions : [];
    let out = '';
    for (let i = 0; i < quasis.length; i++) {
      const quasi = asNode(quasis[i]);
      const cooked = quasi && typeof (quasi.value as { cooked?: string } | undefined)?.cooked === 'string'
        ? (quasi.value as { cooked: string }).cooked
        : '';
      out += cooked;
      if (i < exprs.length) out += String(printExpr(asNode(exprs[i]), ctx));
    }
    return JSON.stringify(out);
  }
  if (node.type === 'ArrayExpression') return '[]';
  if (node.type === 'ObjectExpression') return '({})';
  if (node.type === 'SpreadElement') return printExpr(asNode(node.argument), ctx);
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') return 'undefined';
  if (node.type === 'ThisExpression') return 'undefined';
  throw new Error(`unsupported expression ${node.type}`);
}

export function printTarget(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) throw new Error('missing assignment target');
  if (node.type === 'Identifier') return String(node.name);
  if (node.type === 'MemberExpression') {
    const object = asNode(node.object);
    const prop = node.computed ? undefined : identName(asNode(node.property));
    if (ctx.nodeParam && identName(object) === ctx.nodeParam && prop) return prop;
    if (prop) return `${printExpr(object, ctx)}.${prop}`;
    return printExpr(node, ctx);
  }
  throw new Error(`unsupported assignment target ${node.type}`);
}

function printBump(target: string, op: '+' | '-', rhs: string, ctx: PrintCtx, pad: string): string {
  if (op === '-') return `${pad}if (${target} > 0) ${target} = ${target} - ${rhs};`;
  return `${pad}if (${target} < ${ctx.maxGen}) ${target} = ${target} + ${rhs};`;
}

function storeSet(node: AstNode, ctx: PrintCtx): string | undefined {
  if (node.type !== 'CallExpression') return undefined;
  const callee = asNode(node.callee);
  if (callee?.type !== 'MemberExpression' || callee.computed) return undefined;
  const object = identName(asNode(callee.object));
  const method = identName(asNode(callee.property));
  if (!object || (method !== 'set' && method !== 'update')) return undefined;
  if (!ctx.stores.has(object)) return undefined;
  const args = Array.isArray(node.arguments) ? node.arguments : [];
  const value = asNode(args[0]);
  if (method === 'set') return `${object} = ${printExpr(value, ctx)};`;
  return `${object} = ${ctx.awaitValue};`;
}

function rewriteAwait(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) return ctx.awaitValue;
  if (node.type === 'AwaitExpression') return ctx.awaitValue;
  return printExpr(node, ctx);
}

export function printStmt(stmt: AstNode, indent: number, ctx: PrintCtx): string {
  const pad = '  '.repeat(indent);
  if (stmt.type === 'BlockStatement') {
    return (Array.isArray(stmt.body) ? stmt.body : [])
      .map((child) => asNode(child))
      .filter((child): child is AstNode => Boolean(child))
      .map((child) => printStmt(child, indent, ctx))
      .filter(Boolean)
      .join('\n');
  }
  if (stmt.type === 'IfStatement') {
    const test = printExpr(asNode(stmt.test), ctx);
    const consequent = asNode(stmt.consequent);
    const alternate = asNode(stmt.alternate);
    if (!consequent) return '';
    const inner = printStmt(consequent, indent + 1, ctx);
    if (!alternate) return `${pad}if (${test}) {\n${inner}\n${pad}}`;
    const other = printStmt(alternate, indent + 1, ctx);
    return `${pad}if (${test}) {\n${inner}\n${pad}} else {\n${other}\n${pad}}`;
  }
  if (stmt.type === 'ReturnStatement') {
    return `${pad}return;`;
  }
  if (stmt.type === 'VariableDeclaration') {
    return (Array.isArray(stmt.declarations) ? stmt.declarations : [])
      .map((item) => asNode(item))
      .filter((decl): decl is AstNode => Boolean(decl))
      .map((decl) => {
        const name = identName(asNode(decl.id));
        if (!name) return '';
        const init = asNode(decl.init);
        if (init?.type === 'UpdateExpression') {
          const target = printTarget(asNode(init.argument), ctx);
          return `${printBump(target, init.operator === '--' ? '-' : '+', '1', ctx, pad)}\n${pad}const ${name} = ${target};`;
        }
        if (init?.type === 'CallExpression') {
          const call = calleeName(asNode(init.callee));
          if (call === 'setTimeout' || call === 'setInterval' || call === 'requestAnimationFrame' || call === 'queueMicrotask') {
            return `${pad}const ${name} = 1;`;
          }
        }
        const value = init?.type === 'AwaitExpression' ? ctx.awaitValue : rewriteAwait(init, ctx);
        return `${pad}const ${name} = ${value};`;
      })
      .filter(Boolean)
      .join('\n');
  }
  if (stmt.type === 'ExpressionStatement') {
    const expr = asNode(stmt.expression);
    if (!expr) return '';
    if (expr.type === 'ChainExpression') {
      return printStmt({ type: 'ExpressionStatement', expression: expr.expression, start: stmt.start, end: stmt.end }, indent, ctx);
    }
    if (expr.type === 'AssignmentExpression') {
      const right = asNode(expr.right);
      const target = printTarget(asNode(expr.left), ctx);
      if (expr.operator === '+=' || expr.operator === '-=') {
        const op = expr.operator === '-=' ? '-' : '+';
        const rhs = right?.type === 'Literal' && typeof right.value === 'number' ? String(right.value) : '1';
        return printBump(target, op, rhs, ctx, pad);
      }
      const value = right?.type === 'AwaitExpression' ? ctx.awaitValue : printExpr(right, ctx);
      return `${pad}${target} = ${value};`;
    }
    if (expr.type === 'UpdateExpression') {
      const target = printTarget(asNode(expr.argument), ctx);
      return printBump(target, expr.operator === '--' ? '-' : '+', '1', ctx, pad);
    }
    const stored = storeSet(expr, ctx);
    if (stored) return `${pad}${stored}`;
    if (expr.type === 'CallExpression') {
      const name = calleeName(asNode(expr.callee));
      if (ctx.abortFlag && (name === 'abort' || name?.endsWith('.abort'))) return `${pad}${ctx.abortFlag} = true;`;
      return '';
    }
    if (expr.type === 'TSAsExpression' || expr.type === 'ParenthesizedExpression') {
      return printStmt({ type: 'ExpressionStatement', expression: expr.expression, start: stmt.start, end: stmt.end }, indent, ctx);
    }
    return '';
  }
  if (stmt.type === 'TryStatement') {
    const block = asNode(stmt.block);
    const handler = asNode(stmt.handler);
    const finalizer = asNode(stmt.finalizer);
    const lines = [`${pad}try {`, block ? printStmt(block, indent + 1, ctx) : '', `${pad}}`];
    if (handler) {
      const body = asNode(handler.body);
      lines[lines.length - 1] += ' catch {';
      lines.push(body ? printStmt(body, indent + 1, ctx) : '');
      lines.push(`${pad}}`);
    }
    if (finalizer) {
      lines[lines.length - 1] += ' finally {';
      lines.push(printStmt(finalizer, indent + 1, ctx));
      lines.push(`${pad}}`);
    }
    return lines.join('\n');
  }
  if (
    stmt.type === 'ForStatement' ||
    stmt.type === 'ForOfStatement' ||
    stmt.type === 'ForInStatement' ||
    stmt.type === 'WhileStatement'
  ) {
    const body = asNode(stmt.body);
    if (!body) return '';
    return `${pad}{\n${printStmt(body, indent + 1, ctx)}\n${pad}}`;
  }
  if (stmt.type === 'ThrowStatement') return `${pad}throw new Error("fail");`;
  if (stmt.type === 'EmptyStatement') return '';
  if (stmt.type === 'BreakStatement' || stmt.type === 'ContinueStatement') return `${pad}return;`;
  if (FUNCTION_TYPES.has(stmt.type)) return '';
  throw new Error(`unsupported statement ${stmt.type}`);
}

export function printStmts(stmts: AstNode[], indent: number, ctx: PrintCtx): string[] {
  const lines: string[] = [];
  for (const stmt of stmts) {
    const printed = printStmt(stmt, indent, ctx);
    if (printed) lines.push(printed);
  }
  return lines;
}

export function writesIn(nodes: AstNode[], ctx: PrintCtx): string[] {
  const names = new Set<string>();
  for (const node of nodes) {
    walkAst(node, (part) => {
      if (part.type === 'AssignmentExpression') {
        try {
          names.add(printTarget(asNode(part.left), ctx));
        } catch {
          return;
        }
      }
      if (part.type === 'UpdateExpression') {
        try {
          names.add(printTarget(asNode(part.argument), ctx));
        } catch {
          return;
        }
      }
      if (part.type === 'CallExpression') {
        const stored = storeSet(part, ctx);
        if (stored) names.add(stored.split(' ')[0] ?? '');
      }
    });
  }
  return [...names].filter(Boolean);
}

export function containsAwait(node: AstNode): boolean {
  let found = false;
  const visit = (part: AstNode): void => {
    if (found) return;
    if (part !== node && FUNCTION_TYPES.has(part.type)) return;
    if (part.type === 'AwaitExpression') found = true;
    for (const value of Object.values(part)) {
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
  visit(node);
  return found;
}

export function literalInit(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) return 'undefined';
  if (node.type === 'CallExpression' && identName(asNode(node.callee)) === '$state') {
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    return literalInit(asNode(args[0]), ctx);
  }
  if (node.type === 'CallExpression') {
    const name = calleeName(asNode(node.callee));
    if (name === 'writable' || name === 'readable' || name?.endsWith('.writable')) {
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      return literalInit(asNode(args[0]), ctx);
    }
    return '0';
  }
  if (node.type === 'UpdateExpression') return '0';
  try {
    const printed = printExpr(node, ctx);
    if (printed === '({})' || printed === 'undefined') return '0';
    return printed;
  } catch {
    return '0';
  }
}
