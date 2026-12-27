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
  'sessionStorage',
  'confirm',
  'alert',
  'prompt',
  'getComputedStyle'
]);
const RUNE_ROOTS = new Set(['$state', '$derived', '$effect', '$props', '$bindable', '$inspect', '$host']);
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
  'Response',
  'HTMLElement',
  'Element',
  'Node',
  'SVGElement',
  'DocumentFragment'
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
  'getByteFrequencyData',
  'matches',
  'contains',
  'closest',
  'getActiveElement',
  'getWindow',
  'innerWidth',
  'focus',
  'blur',
  'click',
  'scrollTo',
  'scrollIntoView'
]);
const DATA_METHODS = new Set([
  'set',
  'update',
  'subscribe',
  'get',
  'has',
  'add',
  'delete',
  'clear',
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'includes',
  'indexOf',
  'find',
  'filter',
  'map',
  'forEach',
  'some',
  'every',
  'reduce',
  'concat',
  'slice',
  'join',
  'at',
  'keys',
  'values',
  'entries',
  'toString',
  'then',
  'catch',
  'finally',
  'stop',
  'preventDefault',
  'stopPropagation'
]);
const FREE_SKIP = new Set(['undefined', 'NaN', 'Infinity', 'arguments']);
const COLLECTION_MUTATORS = new Set(['add', 'set', 'delete', 'clear']);
const BUILTIN_ROOTS = new Set([
  'Boolean',
  'Number',
  'String',
  'Array',
  'Object',
  'Math',
  'JSON',
  'Promise',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'SvelteMap',
  'SvelteSet',
  'Date',
  'Error',
  'TypeError',
  'RegExp',
  'Symbol',
  'BigInt',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURI',
  'decodeURI',
  'encodeURIComponent',
  'decodeURIComponent',
  'structuredClone',
  'console'
]);

function collectionCtor(kind: 'Set' | 'Map', args: string[]): string {
  const arg = args[0]?.trim();
  if (
    !arg ||
    arg === '0' ||
    arg === '1' ||
    arg === 'true' ||
    arg === 'false' ||
    arg === 'undefined' ||
    arg === 'null' ||
    /^-?\d+(\.\d+)?$/.test(arg)
  ) {
    return `new ${kind}()`;
  }
  return `new ${kind}(${arg})`;
}

export type PrintCtx = {
  nodeParam?: string;
  awaitValue: string;
  editValue: string;
  maxGen: number;
  stores: Set<string>;
  abortFlag?: string;
  imports?: Map<string, string>;
  hostCells?: Map<string, string>;
  inits?: Map<string, string>;
  fetchNames?: Set<string>;
  jsonValue?: string;
  bindings?: Set<string>;
  inLoop?: boolean;
  inSwitch?: boolean;
  functions?: Set<string>;
  calling?: Set<string>;
  seen?: WeakSet<object>;
  thisFields?: Set<string>;
};

function isDeclaredName(name: string, ctx: PrintCtx): boolean {
  return Boolean(
    ctx.bindings?.has(name) ||
      ctx.stores.has(name) ||
      ctx.hostCells?.has(name) ||
      name === ctx.nodeParam
  );
}

function isFetchCall(name: string | undefined): boolean {
  return name === 'fetch' || Boolean(name?.endsWith('.fetch'));
}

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

const HOST_OBJECTS = new Set(['body', 'dataset', 'style', 'classList', 'documentElement', 'head']);

function hostCell(prop: string, ctx: PrintCtx, asBool = false): string {
  const name = `host_${prop}`;
  if (ctx.hostCells && (!ctx.hostCells.has(name) || (asBool && ctx.hostCells.get(name) === '1'))) {
    const init =
      asBool || prop === 'matches'
        ? 'false'
        : prop === 'innerWidth' || prop === 'innerHeight'
          ? '1024'
          : HOST_OBJECTS.has(prop)
            ? '{}'
            : '1';
    ctx.hostCells.set(name, init);
  }
  return name;
}

function markBoolHosts(node: AstNode | undefined, ctx: PrintCtx): void {
  if (!node || !ctx.hostCells) return;
  const compared = new Set<AstNode>();
  walkAst(node, (part) => {
    if (part.type !== 'BinaryExpression') return;
    if (part.operator !== '===' && part.operator !== '!==' && part.operator !== '==' && part.operator !== '!=') return;
    const left = asNode(part.left);
    const right = asNode(part.right);
    if (left) compared.add(left);
    if (right) compared.add(right);
  });
  walkAst(node, (part) => {
    if (part.type !== 'MemberExpression' || part.computed || !isHostNode(part) || compared.has(part)) return;
    if (asNode(part.object)?.type === 'CallExpression') return;
    const prop = identName(asNode(part.property));
    if (prop) hostCell(prop, ctx, true);
  });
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
      names.push(...patternNames(prop.type === 'RestElement' ? asNode(prop.argument) : asNode(prop.value)));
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

function memberPath(node: AstNode | undefined): string[] {
  if (!node) return [];
  if (node.type === 'Identifier' && typeof node.name === 'string') return [node.name];
  if (node.type === 'MemberExpression' && !node.computed) {
    const prop = identName(asNode(node.property));
    if (!prop) return [];
    return [...memberPath(asNode(node.object)), prop];
  }
  return [];
}

function nodePathCell(node: AstNode | undefined, ctx: PrintCtx): string | undefined {
  if (!node || !ctx.nodeParam) return undefined;
  const path = memberPath(node);
  if (path[0] !== ctx.nodeParam || path.length < 3) return undefined;
  const name = path.slice(1).join('_');
  if (ctx.hostCells && !ctx.hostCells.has(name)) ctx.hostCells.set(name, '0');
  return name;
}

function opaqueHost(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) return '0';
  if (node.type === 'MemberExpression' && !node.computed && identName(asNode(node.property)) === 'matches') {
    return ctx.hostCells ? hostCell('matches', ctx) : 'false';
  }
  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    const name = calleeName(asNode(node.callee));
    if (name === 'matchMedia' || name?.endsWith('.matchMedia')) return `({ matches: ${hostCell('matches', ctx)} })`;
    if (name === 'querySelectorAll' || name?.endsWith('.querySelectorAll')) return '[{}]';
    if (name === 'querySelector' || name?.endsWith('.querySelector')) {
      return hostCell('querySelector', ctx, true);
    }
  }
  return '0';
}

function isCollectionCtor(name: string | undefined): boolean {
  return (
    name === 'Set' ||
    name === 'WeakSet' ||
    name === 'SvelteSet' ||
    name === 'Map' ||
    name === 'WeakMap' ||
    name === 'SvelteMap'
  );
}

function isOpaqueCall(node: AstNode, ctx: PrintCtx): boolean {
  const callee = asNode(node.callee);
  const name = calleeName(callee);
  const method = methodName(callee);
  if (node.type === 'NewExpression' && isCollectionCtor(identName(callee) ?? name)) return false;
  if (isHostNode(node)) return true;
  if (name !== undefined && HOST_CTORS.has(name)) return true;
  if (name === 'fetch' || name?.endsWith('.fetch')) return false;
  if (name !== undefined && HOST_METHODS.has(name)) return !ctx.bindings?.has(name);
  if (callee && isImportNode(callee, ctx) && !isCollectionCtor(identName(callee) ?? name)) return true;
  const object = callee?.type === 'MemberExpression' ? asNode(callee.object) : undefined;
  if (method === 'includes' && (isImportNode(object, ctx) || isHostNode(object))) return true;
  if (callee?.type === 'MemberExpression') {
    const objectName = identName(object);
    if (objectName && stubbedReceiver(objectName, ctx)) return true;
  }
  if (method === undefined || !HOST_METHODS.has(method)) return false;
  if (ctx.bindings?.has(method)) return false;
  if (ctx.nodeParam && identName(object) === ctx.nodeParam) return true;
  if (isHostNode(object) || isImportNode(object, ctx)) return true;
  return (
    method === 'getBoundingClientRect' ||
    method === 'querySelector' ||
    method === 'querySelectorAll' ||
    method === 'getContext' ||
    method === 'matchMedia' ||
    method === 'getByteFrequencyData' ||
    method === 'matches' ||
    method === 'contains' ||
    method === 'closest' ||
    method === 'getActiveElement'
  );
}

function collapseOpaqueMember(objectPrinted: string, prop: string | undefined, ctx: PrintCtx): string | undefined {
  if (objectPrinted !== '0' && objectPrinted !== 'undefined') return undefined;
  if (prop && ctx.hostCells) return hostCell(prop, ctx);
  return '0';
}

function printableMemberObject(printed: string): string {
  return /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(printed) ? `(${printed})` : printed;
}

function stubbedValue(printed: string, ctx: PrintCtx): boolean {
  if (printed === '0' || printed === 'undefined') return true;
  if (/^host_[A-Za-z_$][\w$]*$/.test(printed)) return true;
  if (ctx.hostCells?.has(printed)) return true;
  const init = ctx.inits?.get(printed) ?? ctx.hostCells?.get(printed);
  return init === '0' || init === 'undefined';
}

function stubbedCtor(printed: string, ctx: PrintCtx): boolean {
  return stubbedValue(printed, ctx) || HOST_CTORS.has(printed);
}

function stubbedReceiver(printed: string, ctx: PrintCtx): boolean {
  return stubbedValue(printed, ctx);
}

export function printExpr(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) return 'undefined';
  const seen = ctx.seen ?? new WeakSet<object>();
  if (!ctx.seen) ctx.seen = seen;
  if (seen.has(node)) return '0';
  seen.add(node);
  try {
    return printExprBody(node, ctx);
  } finally {
    seen.delete(node);
  }
}

function printExprBody(node: AstNode, ctx: PrintCtx): string {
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
    let name = String(node.name);
    if (name.startsWith('$')) {
      const bare = name.slice(1);
      if (ctx.stores.has(bare) || ctx.imports?.has(bare) || ctx.bindings?.has(bare)) name = bare;
      else if (RUNE_ROOTS.has(name)) return '0';
      else if (/^[A-Za-z_][\w]*$/.test(bare)) return '0';
    }
    if (ctx.bindings?.has(name) || ctx.stores.has(name)) return name;
    if (name === 'host_response_ok' && ctx.hostCells) {
      if (!ctx.hostCells.has(name)) ctx.hostCells.set(name, 'true');
      return name;
    }
    if (ctx.imports?.has(name)) {
      const known = ctx.imports.get(name);
      if (known && known !== '0') return known;
      return '0';
    }
    if (HOST_ROOTS.has(name) || HOST_CTORS.has(name)) return '0';
    if (BUILTIN_ROOTS.has(name)) return name;
    if (!FREE_SKIP.has(name) && /^[A-Za-z_][\w]*$/.test(name)) return '0';
    return name;
  }
  if (node.type === 'Literal') {
    if (typeof node.value === 'string') return JSON.stringify(node.value);
    if (node.value === null) return 'null';
    if (typeof node.value === 'boolean' || typeof node.value === 'number') return String(node.value);
    return 'undefined';
  }
  if (node.type === 'UnaryExpression') {
    if (node.operator === '!') markBoolHosts(asNode(node.argument), ctx);
    const argument = printExpr(asNode(node.argument), ctx);
    if (node.prefix === false) return `${argument}${node.operator}`;
    const op = String(node.operator ?? '');
    return WORD_UNARY.has(op) ? `${op} ${argument}` : `${op}${argument}`;
  }
  if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
    const left = asNode(node.left);
    const right = asNode(node.right);
    if (node.type === 'BinaryExpression' && (node.operator === '===' || node.operator === '!==' || node.operator === '==' || node.operator === '!=')) {
      const member = left?.type === 'MemberExpression' && isHostNode(left) ? left : right?.type === 'MemberExpression' && isHostNode(right) ? right : undefined;
      const literal = left?.type === 'Literal' ? left : right?.type === 'Literal' ? right : undefined;
      const prop = member ? identName(asNode(member.property)) : undefined;
      if (prop && literal && typeof literal.value === 'string' && ctx.hostCells) {
        const name = hostCell(prop, ctx);
        const same = node.operator === '===' || node.operator === '==';
        ctx.hostCells.set(name, same ? JSON.stringify(literal.value) : '""');
      }
    }
    const printedLeft = printExpr(left, ctx);
    const printedRight = printExpr(right, ctx);
    if (node.type === 'BinaryExpression' && node.operator === 'instanceof' && stubbedCtor(printedRight, ctx)) {
      return 'false';
    }
    return `(${printedLeft} ${node.operator} ${printedRight})`;
  }
  if (node.type === 'ConditionalExpression') {
    return `(${printExpr(asNode(node.test), ctx)} ? ${printExpr(asNode(node.consequent), ctx)} : ${printExpr(asNode(node.alternate), ctx)})`;
  }
  if (node.type === 'MemberExpression' || node.type === 'ChainExpression') {
    const target = node.type === 'ChainExpression' ? asNode(node.expression) : node;
    if (!target) return 'undefined';
    if (target.type !== 'MemberExpression') return printExpr(target, ctx);
    const nodeCell = nodePathCell(target, ctx);
    if (nodeCell) return nodeCell;
    const object = asNode(target.object);
    const printedObject = printExpr(object, ctx);
    return printMember(target, ctx, object, printedObject);
  }
  if (node.type === 'AwaitExpression') return awaitedValue(asNode(node.argument), ctx);
  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    const callee = asNode(node.callee);
    const name = calleeName(callee);
    const method = methodName(callee);
    if (isOpaqueCall(node, ctx)) {
      return opaqueHost(node, ctx);
    }
    if (
      isFetchCall(name) ||
      name === 'text' ||
      name === 'json' ||
      name === 'getUserMedia' ||
      name?.endsWith('.text') ||
      name?.endsWith('.json') ||
      name?.endsWith('.getUserMedia')
    ) {
      if (name === 'json' || name?.endsWith('.json')) return ctx.jsonValue ?? ctx.awaitValue;
      if (name === 'text' || name?.endsWith('.text')) return ctx.awaitValue;
      return ctx.awaitValue;
    }
    if (name === 'setTimeout' || name === 'setInterval' || name === 'requestAnimationFrame' || name === 'queueMicrotask') {
      return '1';
    }
    if (method === 'getTracks' || name === 'getTracks' || name?.endsWith('.getTracks')) return '[{ stop: () => undefined }]';
    if (method === 'querySelectorAll' || name === 'querySelectorAll' || name?.endsWith('.querySelectorAll')) return '[{}]';
    if (node.type === 'NewExpression' && identName(callee) === 'Promise') return ctx.awaitValue;
    const args = (Array.isArray(node.arguments) ? node.arguments : []).map((item) => printExpr(asNode(item), ctx));
    if (node.type === 'NewExpression') {
      const ctor = identName(callee);
      if (ctor === 'Set' || ctor === 'WeakSet' || ctor === 'SvelteSet') {
        return collectionCtor('Set', args);
      }
      if (ctor === 'Map' || ctor === 'WeakMap' || ctor === 'SvelteMap') {
        return collectionCtor('Map', args);
      }
      return 'undefined';
    }
    const memberCallee = callee?.type === 'MemberExpression' ? callee : undefined;
    const memberObject = memberCallee ? asNode(memberCallee.object) : undefined;
    const memberCell = memberCallee ? nodePathCell(memberCallee, ctx) : undefined;
    const objectPrinted = memberObject ? printExpr(memberObject, ctx) : undefined;
    const printedCallee = memberCell
      ? memberCell
      : memberCallee
        ? printMember(memberCallee, ctx, memberObject, objectPrinted ?? 'undefined')
        : printExpr(callee, ctx);
    if (printedCallee === '0' || printedCallee === 'undefined') return '0';
    if (/^host_[A-Za-z_$][\w$]*$/.test(printedCallee)) return opaqueHost(node, ctx);
    if (
      ctx.hostCells?.has(printedCallee) &&
      ctx.hostCells.get(printedCallee) === '0' &&
      !ctx.functions?.has(printedCallee)
    ) {
      return opaqueHost(node, ctx);
    }
    if (memberCallee && objectPrinted !== undefined) {
      if (stubbedReceiver(objectPrinted, ctx)) return opaqueHost(node, ctx);
      const init = ctx.inits?.get(objectPrinted);
      const receiverIsStub = init === '0' || init === '1' || init === 'true' || init === 'false' || init === 'undefined';
      if (method && !DATA_METHODS.has(method) && !ctx.functions?.has(method) && receiverIsStub) {
        return opaqueHost(node, ctx);
      }
    }
    const callable = callee?.type === 'ArrowFunctionExpression' || callee?.type === 'FunctionExpression' ? `(${printedCallee})` : printedCallee;
    return `${callable}(${args.join(', ')})`;
  }
  if (node.type === 'AssignmentExpression') {
    const left = asNode(node.left);
    if (left?.type === 'Identifier' && !isDeclaredName(String(left.name), ctx)) return '0';
    return `${printTarget(left, ctx)} = ${printExpr(asNode(node.right), ctx)}`;
  }
  if (node.type === 'UpdateExpression') {
    const argument = asNode(node.argument);
    if (argument?.type === 'Identifier' && !isDeclaredName(String(argument.name), ctx)) return '0';
    const target = printTarget(argument, ctx);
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
  if (node.type === 'ArrayExpression') {
    const elements = Array.isArray(node.elements) ? node.elements : [];
    return `[${elements
      .map((item) => {
        const part = asNode(item);
        if (!part) return 'undefined';
        if (part.type === 'SpreadElement') {
          const arg = printExpr(asNode(part.argument), ctx);
          if (stubbedValue(arg, ctx)) return undefined;
          return `...${arg}`;
        }
        return printExpr(part, ctx);
      })
      .filter((item): item is string => item !== undefined)
      .join(', ')}]`;
  }
  if (node.type === 'ObjectExpression') {
    const props = (Array.isArray(node.properties) ? node.properties : [])
      .map((item) => asNode(item))
      .filter((item): item is AstNode => item !== undefined)
      .map((item) => {
        if (item.type === 'SpreadElement') {
          const arg = printExpr(asNode(item.argument), ctx);
          if (stubbedValue(arg, ctx)) return undefined;
          return `...${arg}`;
        }
        if (item.type !== 'Property') return undefined;
        if (item.computed) {
          const key = printExpr(asNode(item.key), ctx);
          if (!(key.startsWith('"') || key.startsWith("'") || /^-?\d+(\.\d+)?$/.test(key))) return undefined;
          return `${key}: ${printExpr(asNode(item.value), ctx)}`;
        }
        const key = identName(asNode(item.key)) ?? printExpr(asNode(item.key), ctx);
        return `${key}: ${printExpr(asNode(item.value), ctx)}`;
      })
      .filter((item): item is string => item !== undefined);
    return `{ ${props.join(', ')} }`;
  }
  if (node.type === 'SpreadElement') return printExpr(asNode(node.argument), ctx);
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') return printFunction(node, ctx);
  if (node.type === 'ThisExpression') {
    if (ctx.hostCells && !ctx.hostCells.has('self')) ctx.hostCells.set('self', '0');
    if (ctx.bindings) ctx.bindings.add('self');
    return 'self';
  }
  throw new Error(`unsupported expression ${node.type}`);
}

function printMember(
  target: AstNode,
  ctx: PrintCtx,
  object: AstNode | undefined,
  printedObject: string
): string {
  const objectInit = ctx.inits?.get(printedObject);
  if (
    printedObject === 'undefined' ||
    printedObject === 'null' ||
    objectInit === 'undefined' ||
    objectInit === 'null'
  ) {
    return 'undefined';
  }
  if (object?.type === 'ThisExpression') {
    const propName = identName(asNode(target.property));
    if (propName && ctx.thisFields?.has(propName)) return propName;
    if (propName && ctx.hostCells) return hostCell(`self_${propName}`, ctx);
    return '0';
  }
  if (
    object &&
    (object.type === 'CallExpression' || object.type === 'NewExpression') &&
    isOpaqueCall(object, ctx)
  ) {
    const propName = identName(asNode(target.property));
    if (propName && ctx.hostCells) return hostCell(propName, ctx);
    return '0';
  }
  if (isHostNode(target) && object?.type !== 'CallExpression') {
    const prop = identName(asNode(target.property));
    if (prop && ctx.hostCells) return hostCell(prop, ctx);
    return opaqueHost(target, ctx);
  }
  if (isImportNode(target, ctx)) {
    const root = rootName(target)!;
    const known = ctx.imports?.get(root);
    if (known && known !== '0') return `${known}.${identName(asNode(target.property)) ?? 'value'}`;
    return hostCell(`${root}_${identName(asNode(target.property)) ?? 'value'}`, ctx);
  }
  const prop = target.computed ? printExpr(asNode(target.property), ctx) : (identName(asNode(target.property)) ?? printExpr(asNode(target.property), ctx));
  if (ctx.nodeParam && identName(object) === ctx.nodeParam && !target.computed) return String(prop);
  if (ctx.abortFlag && !target.computed && prop === 'aborted') return ctx.abortFlag;
  if (!target.computed && prop === 'ok' && ctx.fetchNames?.has(identName(object) ?? '')) {
    const name = hostCell('response_ok', ctx);
    if (ctx.hostCells) ctx.hostCells.set(name, 'true');
    return name;
  }
  if (!target.computed && prop === 'status' && ctx.fetchNames?.has(identName(object) ?? '')) {
    const name = hostCell('response_status', ctx);
    if (ctx.hostCells) ctx.hostCells.set(name, '200');
    return name;
  }
  const collapsed = collapseOpaqueMember(printedObject, target.computed ? undefined : identName(asNode(target.property)), ctx);
  if (collapsed !== undefined) return collapsed;
  if (target.computed) return `${printedObject}[${prop}]`;
  return `${printableMemberObject(printedObject)}.${prop}`;
}

function printFunction(node: AstNode, ctx: PrintCtx): string {
  const params = (Array.isArray(node.params) ? node.params : []).flatMap((item) => patternNames(asNode(item)));
  const self = identName(asNode(node.id));
  const fnCtx = {
    ...ctx,
    inLoop: false,
    bindings: new Set([...(ctx.bindings ?? []), ...params]),
    calling: new Set([...(ctx.calling ?? []), ...(self ? [self] : [])])
  };
  const body = asNode(node.body);
  if (body && body.type !== 'BlockStatement') return `(${params.join(', ')}) => (${printExpr(body, fnCtx)})`;
  const lines = body ? printStmt(body, 1, fnCtx) : '';
  return `(${params.join(', ')}) => {\n${lines}\n}`;
}

export function printTarget(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) throw new Error('missing assignment target');
  if (node.type === 'Identifier') {
    const name = String(node.name);
    if (!isDeclaredName(name, ctx)) throw new Error(`unbound assignment ${name}`);
    return name;
  }
  if (node.type === 'MemberExpression') {
    const object = asNode(node.object);
    const prop = node.computed ? undefined : identName(asNode(node.property));
    const nodeCell = nodePathCell(node, ctx);
    if (nodeCell) return nodeCell;
    if (ctx.nodeParam && identName(object) === ctx.nodeParam && prop) return prop;
    if (object?.type === 'ThisExpression' && prop && ctx.thisFields?.has(prop)) return prop;
    if (prop) return `${printableMemberObject(printExpr(object, ctx))}.${prop}`;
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

function awaitedValue(argument: AstNode | undefined, ctx: PrintCtx): string {
  if (argument?.type === 'CallExpression') {
    const name = calleeName(asNode(argument.callee));
    if (name === 'json' || name?.endsWith('.json')) return ctx.jsonValue ?? ctx.awaitValue;
    if (name === 'text' || name?.endsWith('.text')) return ctx.awaitValue;
  }
  return ctx.awaitValue;
}

function rewriteAwait(node: AstNode | undefined, ctx: PrintCtx): string {
  if (!node) return ctx.awaitValue;
  if (node.type === 'AwaitExpression') return awaitedValue(asNode(node.argument), ctx);
  return printExpr(node, ctx);
}

function loopMayRun(stmt: AstNode): boolean {
  if (stmt.type === 'WhileStatement' || stmt.type === 'ForStatement') {
    const test = asNode(stmt.test);
    if (test?.type === 'Literal' && !test.value) return false;
  }
  if (stmt.type === 'ForOfStatement' || stmt.type === 'ForInStatement') {
    const right = asNode(stmt.right);
    if (right?.type === 'ArrayExpression' && (!Array.isArray(right.elements) || right.elements.length === 0)) return false;
  }
  return true;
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
    markBoolHosts(asNode(stmt.test), ctx);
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
    if (ctx.inLoop) return `${pad}return "exit";`;
    const argument = asNode(stmt.argument);
    return argument ? `${pad}return ${printExpr(argument, ctx)};` : `${pad}return;`;
  }
  if (stmt.type === 'VariableDeclaration') {
    return (Array.isArray(stmt.declarations) ? stmt.declarations : [])
      .map((item) => asNode(item))
      .filter((decl): decl is AstNode => Boolean(decl))
      .map((decl) => {
        const name = identName(asNode(decl.id));
        if (!name) return '';
        ctx.bindings?.add(name);
        const init = asNode(decl.init);
        if (init?.type === 'UpdateExpression') {
          const argument = asNode(init.argument);
          if (argument?.type === 'Identifier' && !isDeclaredName(String(argument.name), ctx)) return '';
          const target = printTarget(argument, ctx);
          if (!ctx.inits) ctx.inits = new Map();
          ctx.inits.set(name, target);
          return `${printBump(target, init.operator === '--' ? '-' : '+', '1', ctx, pad)}\n${pad}const ${name} = ${target};`;
        }
        if (init?.type === 'CallExpression') {
          const call = calleeName(asNode(init.callee));
          if (call === 'setTimeout' || call === 'setInterval' || call === 'requestAnimationFrame' || call === 'queueMicrotask') {
            if (!ctx.inits) ctx.inits = new Map();
            ctx.inits.set(name, '1');
            return `${pad}const ${name} = 1;`;
          }
        }
        const value = init?.type === 'AwaitExpression' ? awaitedValue(asNode(init.argument), ctx) : rewriteAwait(init, ctx);
        const awaited = init?.type === 'AwaitExpression' ? asNode(init.argument) : init;
        if (awaited?.type === 'CallExpression' && isFetchCall(calleeName(asNode(awaited.callee)))) {
          ctx.fetchNames?.add(name);
        }
        if (!ctx.inits) ctx.inits = new Map();
        ctx.inits.set(name, value);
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
      const left = asNode(expr.left);
      if (left?.type === 'Identifier' && !isDeclaredName(String(left.name), ctx)) return '';
      const target = printTarget(left, ctx);
      if (expr.operator === '+=' || expr.operator === '-=') {
        const op = expr.operator === '-=' ? '-' : '+';
        const rhs = right?.type === 'Literal' && typeof right.value === 'number' ? String(right.value) : '1';
        return printBump(target, op, rhs, ctx, pad);
      }
      if (/^0\./.test(target) || /^\(0\)\./.test(target)) return '';
      if (left?.type === 'MemberExpression') {
        const objectPrinted = printExpr(asNode(left.object), ctx);
        if (objectPrinted === '0' || objectPrinted === 'undefined' || objectPrinted === 'null') return '';
      }
      const value = right?.type === 'AwaitExpression' ? awaitedValue(asNode(right.argument), ctx) : printExpr(right, ctx);
      const awaited = right?.type === 'AwaitExpression' ? asNode(right.argument) : undefined;
      if (awaited?.type === 'CallExpression' && isFetchCall(calleeName(asNode(awaited.callee))) && asNode(expr.left)?.type === 'Identifier') {
        ctx.fetchNames?.add(String(asNode(expr.left)?.name));
      }
      return `${pad}${target} = ${value};`;
    }
    if (expr.type === 'UpdateExpression') {
      const argument = asNode(expr.argument);
      if (argument?.type === 'Identifier' && !isDeclaredName(String(argument.name), ctx)) return '';
      const target = printTarget(argument, ctx);
      return printBump(target, expr.operator === '--' ? '-' : '+', '1', ctx, pad);
    }
    const stored = storeSet(expr, ctx);
    if (stored) return `${pad}${stored}`;
    if (expr.type === 'LogicalExpression' && (expr.operator === '&&' || expr.operator === '||')) {
      const right = asNode(expr.right);
      if (right?.type === 'AssignmentExpression') {
        const printed = printStmt({ type: 'ExpressionStatement', expression: right, start: stmt.start, end: stmt.end }, indent + 1, ctx);
        const test = printExpr(asNode(expr.left), ctx);
        return expr.operator === '&&' ? `${pad}if (${test}) {\n${printed}\n${pad}}` : `${pad}if (!(${test})) {\n${printed}\n${pad}}`;
      }
    }
    if (expr.type === 'CallExpression') {
      const name = calleeName(asNode(expr.callee));
      const called = methodName(asNode(expr.callee));
      const thenReceiver = asNode(expr.callee)?.type === 'MemberExpression' ? asNode(asNode(expr.callee)?.object) : undefined;
      const thenReceiverCall = thenReceiver?.type === 'CallExpression' ? calleeName(asNode(thenReceiver.callee)) : undefined;
      if ((called === 'then' || called === 'catch' || called === 'finally') && !isFetchCall(thenReceiverCall)) {
        const callback = asNode(Array.isArray(expr.arguments) ? expr.arguments[0] : undefined);
        const body = asNode(callback?.body);
        if (callback && FUNCTION_TYPES.has(callback.type) && body) {
          if (body.type === 'BlockStatement') return printStmt(body, indent, ctx);
          return printStmt({ type: 'ExpressionStatement', expression: body, start: stmt.start, end: stmt.end }, indent, ctx);
        }
      }
      if (ctx.abortFlag && (name === 'abort' || name?.endsWith('.abort'))) return `${pad}${ctx.abortFlag} = true;`;
      if (isOpaqueCall(expr, ctx)) return '';
      if (name === 'fetch' || name === 'json' || name === 'text' || name?.endsWith('.json') || name?.endsWith('.text')) return '';
      if (name === 'setTimeout' || name === 'setInterval' || name === 'requestAnimationFrame' || name === 'queueMicrotask') return '';
      const method = methodName(asNode(expr.callee));
      const receiver = asNode(expr.callee)?.type === 'MemberExpression' ? asNode(asNode(expr.callee)?.object) : undefined;
      const receiverCall = receiver?.type === 'CallExpression' ? calleeName(asNode(receiver.callee)) : undefined;
      const arrayReceiver =
        receiver?.type === 'ArrayExpression' ||
        receiver?.type === 'Identifier' ||
        receiver?.type === 'MemberExpression' ||
        receiver?.type === 'CallExpression' ||
        receiverCall === 'Object.keys' ||
        receiverCall === 'Object.values' ||
        receiverCall === 'Object.entries';
      const arrayCall =
        (method === 'forEach' || method === 'map' || method === 'filter' || method === 'reduce' || method === 'some' || method === 'every' || method === 'find') &&
        arrayReceiver;
      if (method && COLLECTION_MUTATORS.has(method)) {
        const receiverName = identName(receiver);
        const collection = receiverName ? ctx.inits?.get(receiverName) : receiver?.type === 'NewExpression' ? printExpr(receiver, ctx) : undefined;
        const isSet = collection?.startsWith('new Set(') ?? false;
        const isMap = collection?.startsWith('new Map(') ?? false;
        if ((isSet && method !== 'set') || (isMap && method !== 'add')) {
          const printed = printExpr(expr, ctx);
          if (!printed || printed === '0' || printed === '1' || printed === 'undefined') return '';
          return `${pad}${printed};`;
        }
        return '';
      }
      if (!arrayCall) {
        const callee = asNode(expr.callee);
        const local = identName(callee);
        const callable =
          callee?.type === 'ArrowFunctionExpression' ||
          callee?.type === 'FunctionExpression' ||
          Boolean(local && ctx.functions?.has(local) && !ctx.calling?.has(local));
        if (!callable) return '';
        const printed = printExpr(expr, ctx);
        if (!printed || printed === '0' || printed === '1' || printed === 'undefined') return '';
        return `${pad}${printed};`;
      }
      const printed = printExpr(expr, ctx);
      if (!printed || printed === '0' || printed === '1' || printed === 'undefined') return '';
      return `${pad}${printed};`;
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
    if (!loopMayRun(stmt)) return '';
    const left = stmt.type === 'ForOfStatement' || stmt.type === 'ForInStatement' ? asNode(stmt.left) : undefined;
    const decl = left?.type === 'VariableDeclaration' ? asNode(Array.isArray(left.declarations) ? left.declarations[0] : undefined) : undefined;
    const pattern = asNode(decl?.id) ?? left;
    const names = patternNames(pattern);
    for (const name of names) ctx.bindings?.add(name);
    const loopCtx = { ...ctx, inLoop: true };
    const printedBody = printStmt(body, indent + 2, loopCtx);
    const exit = ctx.inLoop ? 'return "exit";' : 'return;';
    const pass = (at: string) =>
      `${at}const loopPass = () => {\n${printedBody}\n${at}  return false;\n${at}};\n${at}const loopState = loopPass();\n${at}if (loopState === "exit") ${exit}`;
    if (stmt.type === 'ForOfStatement' || stmt.type === 'ForInStatement') {
      const binding = names.length === 1 && pattern?.type === 'Identifier' ? names[0] : undefined;
      const right = printExpr(asNode(stmt.right), ctx);
      const iterable = printableMemberObject(right);
      const lines = [`${pad}{`, `${pad}  let loopDone = false;`];
      const bindAt = (index: string, lead: string, at: string) => {
        if (binding) {
          lines.push(`${at}${lead}${binding} = ${right}[${index}];`);
          return;
        }
        if (pattern?.type === 'ObjectPattern') {
          for (const item of Array.isArray(pattern.properties) ? pattern.properties : []) {
            const prop = asNode(item);
            const key = identName(asNode(prop?.key));
            const name = identName(asNode(prop?.value)) ?? key;
            if (key && name) lines.push(`${at}${lead}${name} = ${iterable}[${index}].${key};`);
          }
        }
        if (pattern?.type === 'ArrayPattern') {
          (Array.isArray(pattern.elements) ? pattern.elements : []).forEach((item, slot) => {
            const name = identName(asNode(item));
            if (name) lines.push(`${at}${lead}${name} = ${right}[${index}][${slot}];`);
          });
        }
      };
      if ((binding || pattern?.type === 'ObjectPattern' || pattern?.type === 'ArrayPattern') && stmt.type === 'ForOfStatement') {
        bindAt('0', 'let ', `${pad}  `);
        lines.push(`${pad}  if (${right} && ${iterable}.length > 0) {`, pass(`${pad}    `), `${pad}    if (loopState === "break") loopDone = true;`, `${pad}  }`);
        lines.push(`${pad}  if (!loopDone && ${right} && ${iterable}.length > 1) {`);
        bindAt('1', '', `${pad}    `);
        lines.push(pass(`${pad}    `), `${pad}  }`);
      } else {
        if (binding) lines.push(`${pad}  const ${binding} = 0;`);
        lines.push(`${pad}  if (${right}) {`, pass(`${pad}    `), `${pad}  }`);
      }
      lines.push(`${pad}}`);
      return lines.join('\n');
    }
    if (stmt.type === 'WhileStatement' || stmt.type === 'ForStatement') {
      const test = asNode(stmt.test);
      if (test && !(test.type === 'Literal' && test.value)) {
        markBoolHosts(test, ctx);
        return `${pad}if (${printExpr(test, ctx)}) {\n${pass(`${pad}  `)}\n${pad}}`;
      }
    }
    return `${pad}{\n${pass(`${pad}  `)}\n${pad}}`;
  }
  if (stmt.type === 'SwitchStatement') {
    const discriminant = printExpr(asNode(stmt.discriminant), ctx);
    const switchCtx = { ...ctx, inSwitch: true, inLoop: false };
    const lines = [`${pad}{`, `${pad}  let switchTaken = false;`];
    for (const item of Array.isArray(stmt.cases) ? stmt.cases : []) {
      const branch = asNode(item);
      if (!branch) continue;
      const body = (Array.isArray(branch.consequent) ? branch.consequent : [])
        .map((child) => asNode(child))
        .filter((child): child is AstNode => Boolean(child))
        .map((child) => printStmt(child, indent + 2, switchCtx))
        .filter(Boolean)
        .join('\n');
      if (branch.test) {
        lines.push(
          `${pad}  if (!switchTaken && ${discriminant} === ${printExpr(asNode(branch.test), ctx)}) {`,
          `${pad}    switchTaken = true;`,
          body,
          `${pad}  }`
        );
      } else {
        lines.push(`${pad}  if (!switchTaken) {`, `${pad}    switchTaken = true;`, body, `${pad}  }`);
      }
    }
    lines.push(`${pad}}`);
    return lines.join('\n');
  }
  if (stmt.type === 'ThrowStatement') return `${pad}throw new Error("fail");`;
  if (stmt.type === 'EmptyStatement') return '';
  if (stmt.type === 'BreakStatement') return ctx.inLoop ? `${pad}return "break";` : ctx.inSwitch ? '' : `${pad}return;`;
  if (stmt.type === 'ContinueStatement') return ctx.inLoop ? `${pad}return false;` : `${pad}return;`;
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
          const left = asNode(part.left);
          if (left?.type === 'Identifier' && !isDeclaredName(String(left.name), ctx)) return;
          names.add(printTarget(left, ctx));
        } catch {
          return;
        }
      }
      if (part.type === 'UpdateExpression') {
        try {
          const argument = asNode(part.argument);
          if (argument?.type === 'Identifier' && !isDeclaredName(String(argument.name), ctx)) return;
          names.add(printTarget(argument, ctx));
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
  const seen = new WeakSet<object>();
  const visit = (part: AstNode): void => {
    if (found || seen.has(part)) return;
    seen.add(part);
    if (part !== node && FUNCTION_TYPES.has(part.type)) return;
    if (part.type === 'AwaitExpression') found = true;
    for (const [key, value] of Object.entries(part)) {
      if (key === 'parent' || key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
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

export function safeImportedInit(init: string): string {
  return isPureLiteralInit(init) ? init : '0';
}

function isPureLiteralInit(source: string): boolean {
  let i = 0;
  const skip = (): void => {
    while (i < source.length && /\s/.test(source[i]!)) i += 1;
  };
  const parseString = (): boolean => {
    const quote = source[i];
    if (quote !== '"' && quote !== "'") return false;
    i += 1;
    while (i < source.length) {
      if (source[i] === '\\') {
        i += 2;
        continue;
      }
      if (source[i] === quote) {
        i += 1;
        return true;
      }
      i += 1;
    }
    return false;
  };
  const parseNumber = (): boolean => {
    const start = i;
    if (source[i] === '-') i += 1;
    if (!/\d/.test(source[i] ?? '')) {
      i = start;
      return false;
    }
    while (/\d/.test(source[i] ?? '')) i += 1;
    if (source[i] === '.') {
      i += 1;
      if (!/\d/.test(source[i] ?? '')) return false;
      while (/\d/.test(source[i] ?? '')) i += 1;
    }
    return true;
  };
  const parseIdent = (): boolean => {
    const match = source.slice(i).match(/^[A-Za-z_$][\w$]*/);
    if (!match) return false;
    i += match[0].length;
    return true;
  };
  const parseValue = (): boolean => {
    skip();
    if (source[i] === '"' || source[i] === "'") return parseString();
    if (source[i] === '-' || /\d/.test(source[i] ?? '')) return parseNumber();
    if (source.startsWith('true', i) && !/[\w$]/.test(source[i + 4] ?? '')) {
      i += 4;
      return true;
    }
    if (source.startsWith('false', i) && !/[\w$]/.test(source[i + 5] ?? '')) {
      i += 5;
      return true;
    }
    if (source.startsWith('null', i) && !/[\w$]/.test(source[i + 4] ?? '')) {
      i += 4;
      return true;
    }
    if (source.startsWith('undefined', i) && !/[\w$]/.test(source[i + 9] ?? '')) {
      i += 9;
      return true;
    }
    if (source[i] === '[') {
      i += 1;
      skip();
      if (source[i] === ']') {
        i += 1;
        return true;
      }
      while (true) {
        if (!parseValue()) return false;
        skip();
        if (source[i] === ',') {
          i += 1;
          skip();
          if (source[i] === ']') {
            i += 1;
            return true;
          }
          continue;
        }
        if (source[i] === ']') {
          i += 1;
          return true;
        }
        return false;
      }
    }
    if (source[i] === '{') {
      i += 1;
      skip();
      if (source[i] === '}') {
        i += 1;
        return true;
      }
      while (true) {
        skip();
        if (source[i] === '"' || source[i] === "'") {
          if (!parseString()) return false;
        } else if (!parseIdent()) return false;
        skip();
        if (source[i] !== ':') return false;
        i += 1;
        if (!parseValue()) return false;
        skip();
        if (source[i] === ',') {
          i += 1;
          skip();
          if (source[i] === '}') {
            i += 1;
            return true;
          }
          continue;
        }
        if (source[i] === '}') {
          i += 1;
          return true;
        }
        return false;
      }
    }
    if (source.startsWith('new Set()', i)) {
      i += 9;
      return true;
    }
    if (source.startsWith('new Map()', i)) {
      i += 9;
      return true;
    }
    return false;
  };
  if (!parseValue()) return false;
  skip();
  return i === source.length;
}
