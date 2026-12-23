import type { HazardFinding, HazardKind } from '../types.ts';
import { positionOf, walkAst, type AstNode, type ParsedFile } from './discover.ts';

type Detector = {
  hazard: HazardKind;
  contract: string;
  detect: (file: ParsedFile) => HazardFinding[];
};

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const CANCEL_NAMES =
  /^(cancelled|canceled|stale|aborted|ignore|ignored|token|generation|gen|seq|alive|current|superseded|destroyed|destroy|disposed|mounted|done|running|valid|controller)$/i;
const MUTATING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'set', 'add', 'delete', 'clear', 'setItem', 'removeItem']);
const STATEMENT_MUTATORS = new Set(['set', 'add', 'delete', 'clear', 'setItem', 'removeItem']);
const IMMEDIATE_METHODS = new Set(['map', 'filter', 'forEach', 'reduce', 'reduceRight', 'flatMap', 'find', 'findIndex', 'findLast', 'findLastIndex', 'some', 'every', 'from']);

function finding(
  file: ParsedFile,
  node: AstNode,
  hazard: HazardKind,
  contract: string,
  message: string,
  evidence?: string
): HazardFinding {
  const pos = positionOf(node, file.lineOffset);
  const out: HazardFinding = {
    file: file.file,
    line: pos.line,
    hazard,
    contract,
    verdict: 'NEEDS_RUNTIME_CHECK',
    message
  };
  if (pos.column !== undefined) out.column = pos.column;
  if (evidence !== undefined) out.evidence = evidence;
  return out;
}

function asNode(value: unknown): AstNode | undefined {
  return value && typeof value === 'object' && typeof (value as AstNode).type === 'string' ? (value as AstNode) : undefined;
}

function identName(node: AstNode | undefined): string | undefined {
  return node?.type === 'Identifier' && typeof node.name === 'string' ? node.name : undefined;
}

function bindingName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'PrivateIdentifier' && typeof node.name === 'string') return `#${node.name}`;
  return undefined;
}

function runeCallName(node: AstNode | undefined): string | undefined {
  return node?.type === 'CallExpression' ? calleeName(asNode(node.callee)) : undefined;
}

function isStateRune(name: string | undefined): boolean {
  return name === '$state' || name === '$state.raw';
}

function collectPatternNames(node: AstNode | undefined, names: string[]): void {
  if (!node) return;
  if (node.type === 'Identifier' && typeof node.name === 'string') {
    names.push(node.name);
    return;
  }
  if (node.type === 'AssignmentPattern') {
    collectPatternNames(asNode(node.left), names);
    return;
  }
  if (node.type === 'RestElement') {
    collectPatternNames(asNode(node.argument), names);
    return;
  }
  if (node.type === 'ObjectPattern') {
    const props = Array.isArray(node.properties) ? node.properties : [];
    for (const item of props) {
      const prop = asNode(item);
      if (!prop) continue;
      if (prop.type === 'RestElement') collectPatternNames(prop, names);
      else collectPatternNames(asNode(prop.value), names);
    }
    return;
  }
  if (node.type === 'ArrayPattern') {
    const elements = Array.isArray(node.elements) ? node.elements : [];
    for (const item of elements) collectPatternNames(asNode(item), names);
  }
}

function patternNames(node: AstNode | undefined): string[] {
  const names: string[] = [];
  collectPatternNames(node, names);
  return names;
}

function calleeName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier') return identName(node);
  if (node.type === 'MemberExpression' && !node.computed) {
    const object = identName(asNode(node.object));
    const property = identName(asNode(node.property));
    if (object && property) return `${object}.${property}`;
  }
  return undefined;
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

function walkSkippingNestedFunctions(node: AstNode, visit: (node: AstNode) => void, root: AstNode): void {
  visit(node);
  if (node !== root && FUNCTION_TYPES.has(node.type)) return;
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) {
        const nested = asNode(item);
        if (nested) walkSkippingNestedFunctions(nested, visit, root);
      }
    } else {
      const nested = asNode(child);
      if (nested) walkSkippingNestedFunctions(nested, visit, root);
    }
  }
}

function collectReturns(fn: AstNode): AstNode[] {
  const body = asNode(fn.body);
  if (!body) return [];
  if (fn.type === 'ArrowFunctionExpression' && fn.expression) return [body];
  const returns: AstNode[] = [];
  walkSkippingNestedFunctions(body, (node) => {
    if (node.type === 'ReturnStatement' && asNode(node.argument)) returns.push(asNode(node.argument)!);
  }, body);
  return returns;
}

function isFunctionValue(node: AstNode, program: AstNode): boolean {
  if (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') return true;
  const name = identName(node);
  if (!name) return false;
  return functionFromArg(program, node) !== undefined;
}

function collectBindings(program: AstNode): { states: Set<string>; derived: Set<string>; reactive: Set<string>; mutable: Set<string> } {
  const states = new Set<string>();
  const derived = new Set<string>();
  const reactive = new Set<string>();
  const mutable = new Set<string>();
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const id = asNode(node.id);
    const init = asNode(node.init);
    const names = patternNames(id);
    const initName = calleeName(init?.type === 'CallExpression' ? asNode(init.callee) : undefined);
    for (const name of names) {
      if (initName === '$state' || initName === '$state.raw') {
        states.add(name);
        reactive.add(name);
        mutable.add(name);
      } else if (initName === '$derived' || initName === '$derived.by') {
        derived.add(name);
        reactive.add(name);
      } else if (initName === '$props') {
        reactive.add(name);
        mutable.add(name);
      }
    }
  });
  const body = Array.isArray(program.body) ? program.body : [];
  for (const stmt of body) {
    const node = asNode(stmt);
    if (!node || node.type !== 'VariableDeclaration' || node.kind !== 'let') continue;
    const declarations = Array.isArray(node.declarations) ? node.declarations : [];
    for (const item of declarations) {
      const decl = asNode(item);
      const name = identName(asNode(decl?.id));
      if (name) mutable.add(name);
    }
  }
  return { states, derived, reactive, mutable };
}

function targetNames(node: AstNode | undefined): string[] {
  if (!node) return [];
  if (node.type === 'Identifier' && typeof node.name === 'string') return [node.name];
  if (node.type === 'MemberExpression') return targetNames(asNode(node.object));
  return [];
}

function readsAndWrites(fn: AstNode, names: Set<string>): { reads: Set<string>; writes: Set<string> } {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const ignoreReads = new Set<AstNode>();
  const body = asNode(fn.body);
  if (!body) return { reads, writes };
  const root = fn.expression ? fn : body;
  walkSkippingNestedFunctions(root, (node) => {
    if (node.type === 'AssignmentExpression') {
      const left = asNode(node.left);
      const targets = targetNames(left).filter((name) => names.has(name));
      for (const name of targets) writes.add(name);
      if (node.operator !== '=') {
        for (const name of targets) reads.add(name);
      } else if (left?.type === 'Identifier') {
        ignoreReads.add(left);
      }
    }
    if (node.type === 'UpdateExpression') {
      for (const name of targetNames(asNode(node.argument))) {
        if (names.has(name)) {
          writes.add(name);
          reads.add(name);
        }
      }
    }
    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      names.has(node.name) &&
      !ignoreReads.has(node)
    ) {
      reads.add(node.name);
    }
  }, root);
  return { reads, writes };
}

function isUntrackedRead(fn: AstNode, name: string): boolean {
  const body = asNode(fn.body);
  if (!body) return false;
  let tracked = false;
  walkSkippingNestedFunctions(fn.expression ? fn : body, (node) => {
    if (node.type !== 'CallExpression' || calleeName(asNode(node.callee)) !== 'untrack') return;
    const arg = asNode(Array.isArray(node.arguments) ? node.arguments[0] : undefined);
    if (!arg) return;
    walkAst(arg, (inner) => {
      if (inner.type === 'Identifier' && inner.name === name) tracked = true;
    });
  }, fn.expression ? fn : body);
  if (!tracked) return false;
  let outside = false;
  walkSkippingNestedFunctions(fn.expression ? fn : body, (node) => {
    if (node.type === 'CallExpression' && calleeName(asNode(node.callee)) === 'untrack') return;
    if (node.type === 'Identifier' && node.name === name) outside = true;
  }, fn.expression ? fn : body);
  return !outside;
}

function binaryComparesName(node: AstNode | undefined, name: string): boolean {
  if (!node || node.type !== 'BinaryExpression') return false;
  const op = typeof node.operator === 'string' ? node.operator : '';
  if (op !== '===' && op !== '!==' && op !== '==' && op !== '!=') return false;
  return identName(asNode(node.left)) === name || identName(asNode(node.right)) === name;
}

function testGuardsName(test: AstNode | undefined, name: string): boolean {
  if (!test) return false;
  if (binaryComparesName(test, name)) return true;
  if (test.type === 'UnaryExpression' && test.operator === '!' && binaryComparesName(asNode(test.argument), name)) {
    return true;
  }
  if (test.type === 'LogicalExpression') {
    return testGuardsName(asNode(test.left), name) || testGuardsName(asNode(test.right), name);
  }
  return false;
}

function writesName(node: AstNode | undefined, name: string): boolean {
  if (!node) return false;
  let found = false;
  walkSkippingNestedFunctions(node, (part) => {
    if (part.type === 'AssignmentExpression' && targetNames(asNode(part.left)).includes(name)) found = true;
    if (part.type === 'UpdateExpression' && targetNames(asNode(part.argument)).includes(name)) found = true;
  }, node);
  return found;
}

function writeNodes(fn: AstNode, name: string): AstNode[] {
  const body = asNode(fn.body);
  if (!body) return [];
  const root = fn.expression ? fn : body;
  const writes: AstNode[] = [];
  walkSkippingNestedFunctions(root, (node) => {
    if (node.type === 'AssignmentExpression' && targetNames(asNode(node.left)).includes(name)) writes.push(node);
    if (node.type === 'UpdateExpression' && targetNames(asNode(node.argument)).includes(name)) writes.push(node);
  }, root);
  return writes;
}

function nodeContains(parent: AstNode, child: AstNode): boolean {
  if (parent === child) return true;
  let found = false;
  walkAst(parent, (node) => {
    if (node === child) found = true;
  });
  return found;
}

function isFalsyClear(node: AstNode | undefined): boolean {
  if (!node) return false;
  if (node.type === 'Literal') {
    return node.value === null || node.value === false || node.value === 0 || node.value === '';
  }
  if (node.type === 'Identifier' && (node.name === 'undefined' || node.name === 'null')) return true;
  if (node.type === 'UnaryExpression' && node.operator === 'void') return true;
  return false;
}

function testMentionsName(test: AstNode | undefined, name: string): boolean {
  if (!test) return false;
  if (identName(test) === name) return true;
  if (test.type === 'UnaryExpression' && test.operator === '!') return identName(asNode(test.argument)) === name;
  if (test.type === 'BinaryExpression') {
    return identName(asNode(test.left)) === name || identName(asNode(test.right)) === name;
  }
  if (test.type === 'LogicalExpression') {
    return testMentionsName(asNode(test.left), name) || testMentionsName(asNode(test.right), name);
  }
  return false;
}

function isGuardedWrite(fn: AstNode, name: string): boolean {
  const body = asNode(fn.body);
  if (!body) return false;
  const root = fn.expression ? fn : body;
  const writes = writeNodes(fn, name);
  if (writes.length === 0) return false;
  const guards: AstNode[] = [];
  const truthyGuards: AstNode[] = [];
  walkSkippingNestedFunctions(root, (node) => {
    if (node.type !== 'IfStatement') return;
    if (testGuardsName(asNode(node.test), name)) guards.push(node);
    if (testMentionsName(asNode(node.test), name)) truthyGuards.push(node);
  }, root);
  const allGuarded = writes.every((write) =>
    guards.some((guard) => {
      const consequent = asNode(guard.consequent);
      const alternate = asNode(guard.alternate);
      return (consequent !== undefined && nodeContains(consequent, write)) ||
        (alternate !== undefined && nodeContains(alternate, write));
    })
  );
  if (allGuarded) return true;
  const allClears = writes.every((write) => {
    if (write.type !== 'AssignmentExpression' || write.operator !== '=') return false;
    if (!isFalsyClear(asNode(write.right))) return false;
    return truthyGuards.some((guard) => {
      const consequent = asNode(guard.consequent);
      return consequent !== undefined && nodeContains(consequent, write);
    });
  });
  if (allClears) return true;
  const stmts = Array.isArray(body.body) ? (body.body.map(asNode).filter(Boolean) as AstNode[]) : [];
  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i];
    if (!stmt || stmt.type !== 'IfStatement' || !testGuardsName(asNode(stmt.test), name)) continue;
    const consequent = asNode(stmt.consequent);
    let earlyReturn = false;
    if (consequent) {
      walkSkippingNestedFunctions(consequent, (part) => {
        if (part.type === 'ReturnStatement') earlyReturn = true;
      }, consequent);
    }
    if (!earlyReturn) continue;
    const rest = stmts.slice(i + 1);
    if (rest.some((part) => writesName(part, name)) && !writesName(consequent, name)) return true;
  }
  return false;
}

function isReassignedIn(fn: AstNode, name: string): boolean {
  const body = asNode(fn.body);
  if (!body) return false;
  let found = false;
  walkSkippingNestedFunctions(fn.expression ? fn : body, (node) => {
    if (node.type === 'AssignmentExpression' && targetNames(asNode(node.left)).includes(name)) found = true;
    if (node.type === 'UpdateExpression' && targetNames(asNode(node.argument)).includes(name)) found = true;
  }, fn.expression ? fn : body);
  return found;
}

function effectCallee(node: AstNode): boolean {
  const name = calleeName(asNode(node.callee));
  return name === '$effect' || name === '$effect.pre';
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

function hasPromiseAsync(fn: AstNode, program?: AstNode): boolean {
  let found = Boolean(fn.async);
  const visit = (node: AstNode) => {
    if (node.type === 'AwaitExpression') found = true;
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'fetch' || name === 'Promise' || name === 'then' || name?.endsWith('.then') || name?.endsWith('.getUserMedia')) {
        found = true;
      }
    }
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'then') found = true;
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'getUserMedia') found = true;
    if (node.type === 'NewExpression' && identName(asNode(node.callee)) === 'Promise') found = true;
  };
  if (program) walkWithCallees(fn, program, visit);
  else walkAst(fn, visit);
  return found;
}

function hasTimerAsync(fn: AstNode, program?: AstNode): boolean {
  let found = false;
  const visit = (node: AstNode) => {
    if (node.type !== 'CallExpression') return;
    const name = calleeName(asNode(node.callee));
    if (name === 'setTimeout' || name === 'setInterval' || name === 'requestAnimationFrame' || name === 'queueMicrotask') {
      found = true;
    }
  };
  if (program) walkWithCallees(fn, program, visit);
  else walkAst(fn, visit);
  return found;
}

function hasAsyncWork(fn: AstNode, program?: AstNode): boolean {
  return hasPromiseAsync(fn, program) || hasTimerAsync(fn, program);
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
      const name = bindingName(asNode(node.left));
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
    if (node.type !== 'Identifier' || typeof node.name !== 'string') return;
    if (!gates.has(node.name)) return;
    hit = true;
  });
  return hit;
}

function hasCancelGuard(fn: AstNode, program?: AstNode): boolean {
  const scope = program ?? fn;
  const locals = localsDeclaredIn(fn);
  let found = false;
  walkWithCallees(fn, scope, (node) => {
    if (
      node.type === 'Identifier' &&
      typeof node.name === 'string' &&
      CANCEL_NAMES.test(node.name) &&
      locals.has(node.name)
    ) {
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
  const gates = cleanupGateWrites(fn, scope);
  if (gates.size > 0 && continuationReadsGates(fn, scope, gates)) return true;
  if (hasPromiseAsync(fn, scope)) return false;
  if (!hasTimerAsync(fn, scope)) return false;
  const cleanups = cleanupFunctions(fn, scope);
  return cleanups.some((cleanup) => callsTimerCancel(cleanup));
}

function functionNamedInPrograms(file: ParsedFile, name: string): AstNode | undefined {
  for (const program of file.programs) {
    let found: AstNode | undefined;
    walkAst(program, (node) => {
      if (found) return;
      if (node.type === 'FunctionDeclaration' && identName(asNode(node.id)) === name) {
        found = node;
        return;
      }
      if (node.type === 'VariableDeclarator' && identName(asNode(node.id)) === name) {
        const init = asNode(node.init);
        if (init && FUNCTION_TYPES.has(init.type)) found = init;
      }
    });
    if (found) return found;
  }
  return undefined;
}

function attachmentBody(file: ParsedFile, expr: AstNode | undefined): AstNode | undefined {
  if (!expr) return undefined;
  if (expr.type === 'ArrowFunctionExpression' || expr.type === 'FunctionExpression') return expr;
  if (expr.type === 'Identifier') {
    const name = identName(expr);
    return name ? functionNamedInPrograms(file, name) : undefined;
  }
  if (expr.type === 'LogicalExpression' || expr.type === 'ConditionalExpression') {
    return (
      attachmentBody(file, asNode(expr.right) ?? asNode(expr.consequent)) ??
      attachmentBody(file, asNode(expr.alternate))
    );
  }
  if (expr.type === 'CallExpression') {
    const callee = asNode(expr.callee);
    const factoryName = calleeName(callee);
    if (!factoryName) return undefined;
    const factory = functionNamedInPrograms(file, factoryName);
    if (!factory) return undefined;
    for (const value of collectReturns(factory)) {
      if (FUNCTION_TYPES.has(value.type)) return value;
      if (value.type === 'Identifier') {
        const named = identName(value);
        const resolved = named ? functionNamedInPrograms(file, named) : undefined;
        if (resolved) return resolved;
      }
    }
  }
  return undefined;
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

function referencedNames(node: AstNode): Set<string> {
  const names = new Set<string>();
  walkAst(node, (part) => {
    if (part.type === 'Identifier' && typeof part.name === 'string') names.add(part.name);
  });
  return names;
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

function snapshotsReactive(fn: AstNode, reactive: Set<string>, cleanupNames: Set<string>): boolean {
  const body = asNode(fn.body);
  if (!body) return false;
  let snap = false;
  walkSkippingNestedFunctions(fn.expression ? fn : body, (node) => {
    if (node.type !== 'VariableDeclarator') return;
    const idNames = patternNames(asNode(node.id));
    if (!idNames.some((name) => cleanupNames.has(name))) return;
    const init = asNode(node.init);
    if (!init) return;
    const names = referencedNames(init);
    for (const name of names) if (reactive.has(name)) snap = true;
  }, fn.expression ? fn : body);
  return snap;
}

function derivedCallbacks(program: AstNode): Array<{ node: AstNode; fn: AstNode }> {
  const found: Array<{ node: AstNode; fn: AstNode }> = [];
  walkAst(program, (node) => {
    if (node.type !== 'CallExpression') return;
    const name = calleeName(asNode(node.callee));
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    const first = asNode(args[0]);
    if (name === '$derived.by' && first && (first.type === 'ArrowFunctionExpression' || first.type === 'FunctionExpression')) {
      found.push({ node, fn: first });
    }
    if (name === '$derived' && first) {
      found.push({
        node,
        fn: {
          type: 'ArrowFunctionExpression',
          start: first.start,
          end: first.end,
          ...(first.loc ? { loc: first.loc } : {}),
          body: first,
          expression: true,
          async: false,
          params: []
        }
      });
    }
  });
  return found;
}

function expressionStatementCalls(fn: AstNode): Set<AstNode> {
  const calls = new Set<AstNode>();
  walkAst(fn, (node) => {
    if (node.type !== 'ExpressionStatement') return;
    const expr = asNode(node.expression);
    if (expr?.type === 'CallExpression') calls.add(expr);
  });
  return calls;
}

function collectDerivedWritables(program: AstNode): { bindings: Set<string>; fields: Set<string> } {
  const bindings = new Set<string>();
  const fields = new Set<string>();
  walkAst(program, (node) => {
    if (node.type === 'VariableDeclarator') {
      const initName = runeCallName(asNode(node.init));
      if (isStateRune(initName) || initName === '$props') {
        for (const name of patternNames(asNode(node.id))) bindings.add(name);
      }
      return;
    }
    if (node.type !== 'PropertyDefinition' && node.type !== 'FieldDefinition') return;
    const initName = runeCallName(asNode(node.value) ?? asNode(node.init));
    if (!isStateRune(initName)) return;
    const name = bindingName(asNode(node.key));
    if (name) fields.add(name);
  });
  return { bindings, fields };
}

function memberRootName(node: AstNode | undefined): string | undefined {
  if (!node) return undefined;
  if (node.type === 'Identifier' && typeof node.name === 'string') return node.name;
  if (node.type === 'ChainExpression') return memberRootName(asNode(node.expression));
  if (node.type === 'MemberExpression') return memberRootName(asNode(node.object));
  return undefined;
}

function memberPropertyNames(node: AstNode | undefined): string[] {
  const names: string[] = [];
  let current = node;
  while (current) {
    if (current.type === 'ChainExpression') {
      current = asNode(current.expression);
      continue;
    }
    if (current.type !== 'MemberExpression') break;
    if (!current.computed) {
      const name = bindingName(asNode(current.property));
      if (name) names.push(name);
    }
    current = asNode(current.object);
  }
  return names;
}

function writesReactiveSource(
  target: AstNode | undefined,
  bindings: Set<string>,
  fields: Set<string>,
  locals: Set<string>
): boolean {
  if (!target) return false;
  const direct = bindingName(target);
  if (direct && !locals.has(direct) && (bindings.has(direct) || fields.has(direct))) return true;
  if (target.type !== 'MemberExpression' && target.type !== 'ChainExpression') return false;
  const root = memberRootName(target);
  if (root && bindings.has(root) && !locals.has(root)) return true;
  return memberPropertyNames(target).some((name) => fields.has(name));
}

function localFunction(scope: AstNode, name: string): AstNode | undefined {
  let found: AstNode | undefined;
  walkAst(scope, (node) => {
    if (found) return;
    if (node.type === 'FunctionDeclaration' && identName(asNode(node.id)) === name) found = node;
    if (node.type === 'VariableDeclarator' && identName(asNode(node.id)) === name) {
      const init = asNode(node.init);
      if (init && (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression')) found = init;
    }
  });
  return found;
}

function walkDerivedImmediate(fn: AstNode, visit: (node: AstNode) => void, seen = new Set<AstNode>()): void {
  if (seen.has(fn)) return;
  seen.add(fn);
  const body = asNode(fn.body);
  if (!body) return;
  const root = fn.expression ? fn : body;
  const step = (node: AstNode) => {
    visit(node);
    if (node.type !== 'CallExpression') return;
    const callee = asNode(node.callee);
    const args = Array.isArray(node.arguments) ? node.arguments : [];
    if (callee && (callee.type === 'ArrowFunctionExpression' || callee.type === 'FunctionExpression')) {
      walkDerivedImmediate(callee, visit, seen);
    }
    const calleeId = identName(callee);
    if (calleeId) {
      const local = localFunction(fn, calleeId);
      if (local) walkDerivedImmediate(local, visit, seen);
    }
    if (calleeName(callee) === 'untrack') {
      return;
    }
    if (callee?.type === 'MemberExpression') {
      const method = identName(asNode(callee.property));
      if (method && IMMEDIATE_METHODS.has(method)) {
        for (const arg of args) {
          const callback = asNode(arg);
          if (callback && (callback.type === 'ArrowFunctionExpression' || callback.type === 'FunctionExpression')) {
            walkDerivedImmediate(callback, visit, seen);
          }
        }
      }
    }
  };
  walkSkippingNestedFunctions(root, step, root);
}

function derivedHasSideEffect(
  fn: AstNode,
  bindings: Set<string>,
  fields: Set<string>
): boolean {
  const locals = localsDeclaredIn(fn);
  const statementCalls = expressionStatementCalls(fn);
  let found = false;
  walkDerivedImmediate(fn, (node) => {
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const target = node.type === 'AssignmentExpression' ? asNode(node.left) : asNode(node.argument);
      if (writesReactiveSource(target, bindings, fields, locals)) found = true;
    }
    if (node.type === 'CallExpression') {
      const callee = asNode(node.callee);
      if (callee?.type === 'MemberExpression') {
        const method = identName(asNode(callee.property));
        if (method && MUTATING_METHODS.has(method) && writesReactiveSource(asNode(callee.object), bindings, fields, locals)) {
          if (!STATEMENT_MUTATORS.has(method) || statementCalls.has(node)) found = true;
        }
      }
    }
  });
  return found;
}

function detectAsyncOnMount(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const locals = importedLocals(program, 'svelte', 'onMount');
    locals.add('onMount');
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression') return;
      const name = calleeName(asNode(node.callee));
      if (!name || !locals.has(name)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn || !fn.async) return;
      const returnsCleanup = collectReturns(fn).some((value) => isFunctionValue(value, program));
      if (!returnsCleanup) return;
      findings.push(
        finding(
          file,
          node,
          'async-onmount-cleanup',
          'svelte/src/index-client.js:101',
          'async onMount returns a cleanup function; Svelte ignores a Promise return',
          'onMount keeps cleanup only when typeof cleanup === "function"'
        )
      );
    });
  }
  return findings;
}

function detectEffectCycle(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const { states } = collectBindings(program);
    if (states.size === 0) continue;
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression' || !effectCallee(node)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn) return;
      const { reads, writes } = readsAndWrites(fn, states);
      const shared = [...writes].filter(
        (name) => reads.has(name) && !isUntrackedRead(fn, name) && !isGuardedWrite(fn, name)
      );
      if (shared.length === 0) return;
      findings.push(
        finding(
          file,
          node,
          'effect-cycle',
          'effect',
          `$effect reads and writes ${shared.join(', ')}`,
          'same-run read and write of $state can exceed the effect update depth'
        )
      );
    });
  }
  return findings;
}

function detectEffectAsync(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression' || !effectCallee(node)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn || !hasAsyncWork(fn, program) || hasCancelGuard(fn, program)) return;
      findings.push(
        finding(
          file,
          node,
          'effect-async-no-cancel',
          'effect',
          '$effect starts async work without a stale-run cancel or token guard'
        )
      );
    });
  }
  return findings;
}

function detectAttachAsync(file: ParsedFile): HazardFinding[] {
  if (!file.template) return [];
  const findings: HazardFinding[] = [];
  const program = file.programs[0];
  walkAst(file.template, (node) => {
    if (node.type !== 'AttachTag') return;
    const expr = asNode(node.expression);
    const body = attachmentBody(file, expr);
    if (!body || !program) return;
    if (!hasAsyncWork(body, program) || hasCancelGuard(body, program)) return;
    findings.push(
      finding(
        file,
        expr ?? node,
        'attach-async-no-cancel',
        'svelte/src/internal/client/dom/elements/attachments.js:28',
        '{@attach} starts async work without a cancel, clear, or disconnect guard on teardown'
      )
    );
  });
  return findings;
}

function detectOnMountAsync(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const locals = importedLocals(program, 'svelte', 'onMount');
    locals.add('onMount');
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression') return;
      const name = calleeName(asNode(node.callee));
      if (!name || !locals.has(name)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn || !hasAsyncWork(fn, program) || hasCancelGuard(fn, program)) return;
      findings.push(
        finding(
          file,
          node,
          'onmount-async-no-cancel',
          'svelte/src/index-client.js:91',
          'onMount starts async work without a cancel or dispose gate on teardown'
        )
      );
    });
  }
  return findings;
}

function detectCleanupStaleRef(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const { reactive, mutable } = collectBindings(program);
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression' || !effectCallee(node)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn) return;
      const locals = localsDeclaredIn(fn);
      for (const cleanup of cleanupFunctions(fn, program)) {
        const refs = [...referencedNames(cleanup)].filter((name) => {
          if (locals.has(name)) return false;
          if (reactive.has(name)) return true;
          if (!mutable.has(name)) return false;
          return isReassignedIn(fn, name);
        });
        if (refs.length === 0) continue;
        const live = !snapshotsReactive(fn, reactive, new Set(refs));
        findings.push(
          finding(
            file,
            node,
            'effect-cleanup-stale-ref',
            'effect',
            `$effect cleanup reads mutable ${refs.join(', ')}`,
            live ? 'live-ref' : 'snapshot'
          )
        );
      }
    });
  }
  return findings;
}

function detectCreateSubscriber(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const locals = importedLocals(program, 'svelte/reactivity', 'createSubscriber');
    locals.add('createSubscriber');
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression') return;
      const name = calleeName(asNode(node.callee));
      if (!name || !locals.has(name)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn) return;
      const returnsTeardown = collectReturns(fn).some((value) => isFunctionValue(value, program));
      if (returnsTeardown) return;
      findings.push(
        finding(
          file,
          node,
          'create-subscriber-lifecycle',
          'create-subscriber',
          'createSubscriber start callback does not return a teardown function'
        )
      );
    });
  }
  return findings;
}

function baseName(file: ParsedFile): string {
  const parts = file.file.split(/[\\/]/);
  return parts[parts.length - 1] ?? file.file;
}

function isServerModuleFile(file: ParsedFile): boolean {
  return /^(?:\+(?:page|layout)\.server|\+server|hooks\.server)\.[cm]?[jt]s$/.test(baseName(file));
}

function isLoadFile(file: ParsedFile): boolean {
  return /^(?:\+(?:page|layout)(?:\.server)?)\.[cm]?[jt]s$/.test(baseName(file));
}

function kitLocals(program: AstNode, exported: string): Set<string> {
  return importedLocals(program, '@sveltejs/kit', exported);
}

function callMatches(node: AstNode, names: Set<string>): boolean {
  if (node.type !== 'CallExpression') return false;
  const name = calleeName(asNode(node.callee));
  return Boolean(name && names.has(name));
}

function tryCalls(node: AstNode, names: Set<string>): boolean {
  let found = false;
  const block = asNode(node.block);
  if (!block) return false;
  walkAst(block, (part) => {
    if (callMatches(part, names)) found = true;
  });
  return found;
}

function catchRethrowsKit(handler: AstNode, redirectNames: Set<string>, errorNames: Set<string>): boolean {
  const body = asNode(handler.body);
  if (!body) return false;
  const param = identName(asNode(handler.param));
  let rethrows = false;
  walkAst(body, (node) => {
    if (node.type !== 'ThrowStatement') return;
    const arg = asNode(node.argument);
    if (!arg) {
      rethrows = true;
      return;
    }
    if (param && identName(arg) === param) rethrows = true;
  });
  if (rethrows) return true;
  let sawGuard = false;
  walkAst(body, (node) => {
    if (node.type !== 'CallExpression') return;
    const name = calleeName(asNode(node.callee));
    if (name && (redirectNames.has(name) || errorNames.has(name) || name === 'isRedirect' || name === 'isHttpError')) {
      sawGuard = true;
    }
  });
  if (!sawGuard) return false;
  walkAst(body, (node) => {
    if (node.type === 'ThrowStatement') rethrows = true;
  });
  return rethrows;
}

function detectKitRedirectSwallowed(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const redirects = kitLocals(program, 'redirect');
    const errors = kitLocals(program, 'error');
    const isRedirects = kitLocals(program, 'isRedirect');
    const isHttpErrors = kitLocals(program, 'isHttpError');
    walkAst(program, (node) => {
      if (node.type !== 'TryStatement') return;
      const throwsRedirect = tryCalls(node, redirects);
      const throwsError = tryCalls(node, errors);
      if (!throwsRedirect && !throwsError) return;
      const handler = asNode(node.handler);
      if (!handler) return;
      if (catchRethrowsKit(handler, isRedirects, isHttpErrors)) return;
      findings.push(
        finding(
          file,
          node,
          'kit-redirect-swallowed',
          'kit-control-flow',
          throwsRedirect
            ? 'try/catch swallows redirect() without rethrowing isRedirect'
            : 'try/catch swallows error() without rethrowing isHttpError'
        )
      );
    });
  }
  return findings;
}

function moduleLevelStateNodes(program: AstNode): AstNode[] {
  const found: AstNode[] = [];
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
      const init = asNode(decl?.init);
      const initName = calleeName(init?.type === 'CallExpression' ? asNode(init.callee) : undefined);
      if (initName === '$state' || initName === '$state.raw') found.push(decl ?? node);
    }
  }
  return found;
}

function detectKitSharedModuleState(file: ParsedFile): HazardFinding[] {
  if (!isServerModuleFile(file) && !file.abs.endsWith('.svelte.ts') && !file.abs.endsWith('.svelte.js')) {
    return [];
  }
  if (!isServerModuleFile(file)) return [];
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    for (const node of moduleLevelStateNodes(program)) {
      findings.push(
        finding(
          file,
          node,
          'kit-shared-module-state',
          'kit-ssr-isolation',
          'module-level $state in a server load, endpoint, or hook is shared across requests'
        )
      );
    }
  }
  return findings;
}

function importedSharedStateFiles(file: ParsedFile, files: ParsedFile[]): ParsedFile[] {
  const specs = [...file.source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1] ?? '');
  const hits: ParsedFile[] = [];
  for (const other of files) {
    if (!other.abs.endsWith('.svelte.ts') && !other.abs.endsWith('.svelte.js')) continue;
    const stem = other.file.replace(/\.(svelte\.[jt]s)$/, '');
    if (specs.some((spec) => spec.includes(stem.split('/').pop() ?? stem) || other.file.endsWith(spec.replace(/^\.\//, '')))) {
      if (other.programs.some((program) => moduleLevelStateNodes(program).length > 0)) hits.push(other);
    }
  }
  return hits;
}

function beforeNavigateLocals(program: AstNode): Set<string> {
  return importedLocals(program, '$app/navigation', 'beforeNavigate');
}

function cancelBeforeAwait(fn: AstNode): boolean {
  const body = asNode(fn.body);
  if (!body) return false;
  let sawAwait = false;
  let cancelBefore = false;
  walkSkippingNestedFunctions(fn.expression ? fn : body, (node) => {
    if (node.type === 'AwaitExpression') sawAwait = true;
    if (!sawAwait && node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'cancel' || name?.endsWith('.cancel')) cancelBefore = true;
    }
  }, fn.expression ? fn : body);
  return cancelBefore;
}

function detectKitAsyncBeforeNavigate(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const locals = beforeNavigateLocals(program);
    walkAst(program, (node) => {
      if (node.type !== 'CallExpression') return;
      const name = calleeName(asNode(node.callee));
      if (!name || !locals.has(name)) return;
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      const fn = functionFromArg(program, asNode(args[0]));
      if (!fn || !fn.async) return;
      if (cancelBeforeAwait(fn)) return;
      findings.push(
        finding(
          file,
          node,
          'kit-async-beforenavigate',
          'kit-navigate',
          'async beforeNavigate cannot cancel after await because Kit does not wait for the callback'
        )
      );
    });
  }
  return findings;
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
    if (declaration.kind !== 'let' && declaration.kind !== 'var') continue;
    const declarations = Array.isArray(declaration.declarations) ? declaration.declarations : [];
    for (const item of declarations) {
      const name = identName(asNode(asNode(item)?.id));
      if (name) names.add(name);
    }
  }
  for (const node of moduleLevelStateNodes(program)) {
    const name = identName(asNode(node.id));
    if (name) names.add(name);
  }
  return names;
}

function detectKitStaleLoad(file: ParsedFile): HazardFinding[] {
  if (!isLoadFile(file)) return [];
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const mutable = moduleMutableNames(program);
    for (const fn of loadFunctions(program)) {
      const { reads, writes } = readsAndWrites(fn, mutable);
      const usesCache = [...reads, ...writes].length > 0;
      if (!usesCache) continue;
      findings.push(
        finding(
          file,
          fn,
          'kit-stale-load',
          'kit-load',
          'load reads or writes module cache without depends, so invalidate can race'
        )
      );
    }
  }
  return findings;
}

function sveltePrograms(file: ParsedFile): { instance?: AstNode; module?: AstNode } {
  const out: { instance?: AstNode; module?: AstNode } = {};
  if (!file.abs.endsWith('.svelte')) {
    if (file.programs[0]) out.module = file.programs[0];
    return out;
  }
  const hasModule = /<script\b[^>]*\bmodule\b/.test(file.source);
  const hasInstance = /<script\b(?![^>]*\bmodule\b)/.test(file.source);
  if (hasInstance && hasModule) {
    if (file.programs[0]) out.instance = file.programs[0];
    if (file.programs[1]) out.module = file.programs[1];
    return out;
  }
  if (hasModule && file.programs[0]) out.module = file.programs[0];
  else if (hasInstance && file.programs[0]) out.instance = file.programs[0];
  return out;
}

function writesNames(program: AstNode | undefined, names: Set<string>): boolean {
  if (!program || names.size === 0) return false;
  let found = false;
  const visit = (node: AstNode): void => {
    if (node !== program && FUNCTION_TYPES.has(node.type)) return;
    const call = node.type === 'CallExpression' ? calleeName(asNode(node.callee)) : undefined;
    if (call === '$effect' || call === '$effect.pre' || call === '$effect.root' || call === '$derived' || call === '$derived.by') {
      return;
    }
    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
      const target = node.type === 'AssignmentExpression' ? asNode(node.left) : asNode(node.argument);
      for (const name of targetNames(target)) if (names.has(name)) found = true;
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) {
          const nested = asNode(item);
          if (nested) visit(nested);
        }
      } else {
        const nested = asNode(child);
        if (nested) visit(nested);
      }
    }
  };
  visit(program);
  return found;
}

function detectModuleSsrLeak(file: ParsedFile): HazardFinding[] {
  const { instance, module } = sveltePrograms(file);
  const moduleProgram = module ?? (!file.abs.endsWith('.svelte') ? file.programs[0] : undefined);
  if (!moduleProgram) return [];
  const states = moduleLevelStateNodes(moduleProgram);
  if (states.length === 0) return [];
  const names = new Set<string>();
  for (const node of states) {
    const name = identName(asNode(node.id));
    if (name) names.add(name);
  }
  const written = writesNames(instance, names) || writesNames(moduleProgram, names);
  if (!written) return [];
  if (isServerModuleFile(file)) return [];
  return states.map((node) =>
    finding(
      file,
      node,
      'module-ssr-leak',
      'module-state',
      'module-level $state is written during render and leaks across SSR requests'
    )
  );
}

function detectDerivedSideEffect(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const { bindings, fields } = collectDerivedWritables(program);
    for (const item of derivedCallbacks(program)) {
      if (!derivedHasSideEffect(item.fn, bindings, fields)) continue;
      findings.push(
        finding(
          file,
          item.node,
          'derived-side-effect',
          'svelte/src/internal/client/reactivity/sources.js:149',
          '$derived writes a reactive source that set() guards with state_unsafe_mutation',
          'check_mutation throws when active_reaction has DERIVED'
        )
      );
    }
  }
  return findings;
}

const EDIT_HANDLER = /^(on)?(text)?(change|input|edit|editingchange)$/i;
const OWNERSHIP_NAME = /^(editing|isEditing|edit|token|gen|generation|seq|expandGen|requestId|version|alive|disposed|cancelled|canceled|stale|aborted)$/i;

function templateBindNames(file: ParsedFile): Set<string> {
  const names = new Set<string>();
  if (!file.template) return names;
  walkAst(file.template, (node) => {
    if (node.type === 'BindDirective' || node.type === 'BindTag') {
      const expr = asNode(node.expression) ?? asNode(node.value);
      const name = identName(expr) ?? memberRootName(expr);
      if (name) names.add(name);
    }
    if (node.type === 'Attribute' && typeof node.name === 'string' && node.name.startsWith('bind:')) {
      const vals = Array.isArray(node.value) ? node.value : [];
      for (const item of vals) {
        const part = asNode(item);
        const expr = part?.type === 'ExpressionTag' ? asNode(part.expression) : part;
        const name = identName(expr) ?? memberRootName(expr);
        if (name) names.add(name);
      }
    }
  });
  return names;
}

function syncEditWriters(program: AstNode, states: Set<string>): Set<string> {
  const edited = new Set<string>();
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator' && node.type !== 'FunctionDeclaration') return;
    let name: string | undefined;
    let fn: AstNode | undefined;
    if (node.type === 'FunctionDeclaration') {
      name = identName(asNode(node.id));
      fn = node;
    } else {
      name = identName(asNode(node.id));
      const init = asNode(node.init);
      if (init && FUNCTION_TYPES.has(init.type)) fn = init;
    }
    if (!name || !fn || fn.async) return;
    if (!EDIT_HANDLER.test(name) && !/Change$/i.test(name)) return;
    for (const state of states) {
      if (writesName(fn, state)) edited.add(state);
    }
  });
  return edited;
}

function awaitStarts(fn: AstNode): number[] {
  const starts: number[] = [];
  walkAst(fn, (node) => {
    if (node.type === 'AwaitExpression') starts.push(node.start);
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'then') starts.push(node.start);
    if (node.type === 'CallExpression') {
      const name = calleeName(asNode(node.callee));
      if (name === 'then' || name?.endsWith('.then')) starts.push(node.start);
    }
  });
  return starts;
}

function hasOwnershipGuardAfter(fn: AstNode, after: number): boolean {
  let hit = false;
  walkAst(fn, (node) => {
    if (hit || node.start < after) return;
    if (node.type === 'Identifier' && typeof node.name === 'string' && OWNERSHIP_NAME.test(node.name)) {
      hit = true;
    }
    if (node.type === 'MemberExpression' && identName(asNode(node.property)) === 'aborted') hit = true;
    if (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') {
      const left = identName(asNode(node.left));
      const right = identName(asNode(node.right));
      if ((left && OWNERSHIP_NAME.test(left)) || (right && OWNERSHIP_NAME.test(right))) hit = true;
    }
  });
  return hit;
}

function detectStaleAsyncWrite(file: ParsedFile): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const program of file.programs) {
    const { states } = collectBindings(program);
    if (states.size === 0) continue;
    const editable = new Set([...templateBindNames(file), ...syncEditWriters(program, states)]);
    if (editable.size === 0) continue;
    const candidates: Array<{ fn: AstNode; site: AstNode }> = [];
    walkAst(program, (node) => {
      if (node.type === 'FunctionDeclaration' && node.async) {
        candidates.push({ fn: node, site: node });
        return;
      }
      if (node.type !== 'VariableDeclarator') return;
      const init = asNode(node.init);
      if (init && FUNCTION_TYPES.has(init.type) && (init.async || awaitStarts(init).length > 0)) {
        candidates.push({ fn: init, site: node });
      }
    });
    for (const { fn, site } of candidates) {
      const awaits = awaitStarts(fn);
      if (awaits.length === 0 && !fn.async) continue;
      const after = awaits.length > 0 ? Math.min(...awaits) : fn.start;
      for (const state of editable) {
        if (!writesName(fn, state)) continue;
        let writesAfter = false;
        walkAst(fn, (part) => {
          if (part.type !== 'AssignmentExpression' && part.type !== 'UpdateExpression') return;
          if (part.start < after) return;
          const target = part.type === 'AssignmentExpression' ? asNode(part.left) : asNode(part.argument);
          if (targetNames(target).includes(state)) writesAfter = true;
        });
        if (!writesAfter) continue;
        if (hasOwnershipGuardAfter(fn, after)) continue;
        findings.push(
          finding(
            file,
            site,
            'stale-async-write',
            'stale-async-write',
            `async handler writes editable $state ${state} after await without a generation or editing guard`
          )
        );
        break;
      }
    }
  }
  return findings;
}

const TLA_COVERED = new Set<HazardKind>([
  'effect-async-no-cancel',
  'attach-async-no-cancel',
  'onmount-async-no-cancel',
  'stale-async-write',
  'kit-stale-load'
]);

export const DETECTORS: Detector[] = [
  { hazard: 'async-onmount-cleanup', contract: 'svelte/src/index-client.js:101', detect: detectAsyncOnMount },
  { hazard: 'effect-cycle', contract: 'effect', detect: detectEffectCycle },
  { hazard: 'effect-async-no-cancel', contract: 'effect', detect: detectEffectAsync },
  {
    hazard: 'attach-async-no-cancel',
    contract: 'svelte/src/internal/client/dom/elements/attachments.js:28',
    detect: detectAttachAsync
  },
  {
    hazard: 'onmount-async-no-cancel',
    contract: 'svelte/src/index-client.js:91',
    detect: detectOnMountAsync
  },
  {
    hazard: 'stale-async-write',
    contract: 'stale-async-write',
    detect: detectStaleAsyncWrite
  },
  { hazard: 'effect-cleanup-stale-ref', contract: 'effect', detect: detectCleanupStaleRef },
  { hazard: 'create-subscriber-lifecycle', contract: 'create-subscriber', detect: detectCreateSubscriber },
  { hazard: 'derived-side-effect', contract: 'svelte/src/internal/client/reactivity/sources.js:149', detect: detectDerivedSideEffect },
  { hazard: 'kit-redirect-swallowed', contract: 'kit-control-flow', detect: detectKitRedirectSwallowed },
  { hazard: 'kit-shared-module-state', contract: 'kit-ssr-isolation', detect: detectKitSharedModuleState },
  { hazard: 'kit-async-beforenavigate', contract: 'kit-navigate', detect: detectKitAsyncBeforeNavigate },
  { hazard: 'kit-stale-load', contract: 'kit-load', detect: detectKitStaleLoad },
  { hazard: 'module-ssr-leak', contract: 'module-state', detect: detectModuleSsrLeak }
];

function detectImportedSharedState(files: ParsedFile[]): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const file of files) {
    if (!isServerModuleFile(file) && !isLoadFile(file)) continue;
    for (const shared of importedSharedStateFiles(file, files)) {
      for (const program of shared.programs) {
        for (const node of moduleLevelStateNodes(program)) {
          findings.push(
            finding(
              shared,
              node,
              'kit-shared-module-state',
              'kit-ssr-isolation',
              `module-level $state in ${shared.file} is imported by server load ${file.file}`
            )
          );
        }
      }
    }
  }
  return findings;
}

export function detectHazards(files: ParsedFile[]): HazardFinding[] {
  const findings: HazardFinding[] = [];
  for (const file of files) {
    try {
      for (const detector of DETECTORS) {
        if (TLA_COVERED.has(detector.hazard)) continue;
        for (const hit of detector.detect(file)) findings.push({ ...hit, engine: 'ast' });
      }
    } catch {
      continue;
    }
  }
  try {
    for (const hit of detectImportedSharedState(files)) findings.push({ ...hit, engine: 'ast' });
  } catch {
    return findings;
  }
  return findings;
}
