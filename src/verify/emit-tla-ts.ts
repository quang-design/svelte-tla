import type { Bounds, FlowSlice, ModelCell } from './ir.ts';

function cap(bounds: Bounds, name: 'inflight' | 'nav' | 'gen'): number {
  if (name === 'inflight') return bounds.maxInflight;
  if (name === 'nav') return bounds.maxNav;
  return bounds.maxGen;
}

function callableInit(init: string): boolean {
  const trimmed = init.trim();
  return (
    /^(?:async\s+)?function\b/.test(trimmed) ||
    /^(?:async\s*)?\([^)]*\)\s*=>/.test(trimmed) ||
    /^(?:async\s*)?[A-Za-z_$][\w$]*\s*=>/.test(trimmed)
  );
}

function initNames(init: string): string[] {
  return [...init.matchAll(/\b[A-Za-z_$][\w$]*\b/g)].map((match) => match[0]!);
}

function orderedRest(cells: ModelCell[]): ModelCell[] {
  const names = new Set(cells.map((cell) => cell.name));
  const pending = [...cells];
  const ordered: ModelCell[] = [];
  const placed = new Set<string>();
  while (pending.length > 0) {
    const index = pending.findIndex((cell) =>
      initNames(cell.init).every((name) => name === cell.name || !names.has(name) || placed.has(name))
    );
    if (index < 0) return [...ordered, ...pending];
    const [cell] = pending.splice(index, 1);
    ordered.push(cell!);
    placed.add(cell!.name);
  }
  return ordered;
}

function declared(cells: ModelCell[]): string[] {
  const hosts = cells.filter((cell) => cell.name.startsWith('host_'));
  const fns = cells.filter((cell) => !cell.name.startsWith('host_') && callableInit(cell.init));
  const rest = orderedRest(cells.filter((cell) => !cell.name.startsWith('host_') && !callableInit(cell.init)));
  return [...hosts, ...fns, ...rest].map((cell) => `let ${cell.name} = ${cell.init};`);
}

function indentBody(lines: string[]): string[] {
  return lines.flatMap((line) => line.split('\n')).filter((line) => line.length > 0);
}

function asState(lines: string[], cells: Set<string>): string[] {
  return indentBody(lines).map((line) =>
    line.replace(/^(\s*)const ([A-Za-z_$][\w$]*) = /, (match, pad: string, name: string) =>
      cells.has(name) ? `${pad}${name} = ` : match
    )
  );
}

function snapshotWrites(writes: string[]): { before: string[]; changed: string } {
  const names = writes.filter((name) => /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])*$/.test(name));
  if (names.length === 0) return { before: [], changed: 'true' };
  const slot = (name: string) => name.replace(/[^\w$]/g, '_');
  const read = (name: string) => {
    const root = name.split(/[.\[]/)[0];
    return name === root ? name : `(${root} == null ? undefined : ${name})`;
  };
  return {
    before: names.map((name) => `  const before_${slot(name)} = ${read(name)};`),
    changed: names.map((name) => `${read(name)} !== before_${slot(name)}`).join(' || ')
  };
}

function writtenPaths(lines: string[]): string[] {
  const names: string[] = [];
  for (const line of lines) {
    for (const part of line.split('\n')) {
      const match = part.match(/^\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])*)\s*=/);
      if (match?.[1]) names.push(match[1]);
    }
  }
  return names;
}

function writtenCells(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): Set<string> {
  const names = new Set<string>();
  for (const action of [slice.start, slice.cleanup, slice.resolve, ...slice.steps]) {
    for (const line of action.body) {
      for (const part of line.split('\n')) {
        const match = part.match(/^\s*([A-Za-z_$][\w$]*)\s*=/);
        if (match?.[1]) names.add(match[1]);
      }
    }
  }
  return names;
}

function obs(cells: ModelCell[], name: string): string {
  const used = new Set(cells.map((cell) => cell.name));
  if (!used.has(name)) return name;
  let next = `obs_${name}`;
  while (used.has(next)) next = `_${next}`;
  return next;
}

function wrapApply(body: string[], taken: Set<string> = new Set()): string[] {
  let name = 'apply';
  while (taken.has(name)) name = `_${name}`;
  return [`  const ${name} = () => {`, ...body.map((line) => (line.startsWith('  ') ? `  ${line}` : `    ${line}`)), '  };', `  ${name}();`];
}

function assignedNames(lines: string[]): string[] {
  const names = new Set<string>();
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_$][\w$]*)\s*=/);
    if (match?.[1]) names.add(match[1]);
  }
  return [...names];
}

function referencedNames(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): Set<string> {
  const names = new Set<string>();
  const bodies = [slice.start.body, slice.cleanup.body, slice.resolve.body, ...slice.steps.map((step) => step.body)];
  for (const lines of bodies) {
    for (const line of lines) {
      for (const match of line.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
        if (match[1]) names.add(match[1]);
      }
    }
  }
  return names;
}

function booleanGuardNames(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): Set<string> {
  const names = new Set<string>();
  const bodies = [slice.start.body, slice.cleanup.body, slice.resolve.body, ...slice.steps.map((step) => step.body)];
  for (const lines of bodies) {
    for (const line of lines) {
      for (const match of line.matchAll(/(?:if\s*\(|&&|\|\||!)\s*([A-Za-z_$][\w$]*)\b/g)) {
        if (match[1]) names.add(match[1]);
      }
    }
  }
  return names;
}

function emitLifecycle(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const writes = snapshotWrites(slice.writes);
  const written = writtenCells(slice);
  const attached = obs(slice.cells, 'attached');
  const inflight = obs(slice.cells, 'inflight');
  const late = obs(slice.cells, 'late');
  const locals = new Set(slice.start.reinit.map((cell) => cell.name));
  const guards = booleanGuardNames(slice);
  const referenced = referencedNames(slice);
  const toggleCells = slice.cells.filter(
    (cell) =>
      (cell.init === 'true' || cell.init === 'false') &&
      !written.has(cell.name) &&
      !locals.has(cell.name) &&
      (guards.has(cell.name) || referenced.has(cell.name))
  );
  const orderedToggles = [
    ...toggleCells.filter((cell) => guards.has(cell.name)),
    ...toggleCells.filter((cell) => !guards.has(cell.name))
  ].slice(0, 3);
  const toggles = orderedToggles
    .map(
      (cell) =>
        `export const ${cell.name}On = () => {\n  ${cell.name} = true;\n};\n\nexport const ${cell.name}Off = () => {\n  ${cell.name} = false;\n};`
    )
    .join('\n\n');
  const startBody = asState(slice.start.body, names);
  const startExtras = [
    `  if (!${attached}) return;`,
    `  if (${inflight} >= ${cap(slice.bounds, 'inflight')}) return;`,
    ...slice.start.reinit
      .filter((cell) => !startBody.some((line) => line.includes(`${cell.name} =`)))
      .map((cell) => `  ${cell.name} = ${cell.init};`),
    ...abortReset(slice.cells),
    ...startBody,
    `  ${inflight} = ${inflight} + 1;`
  ];
  const cleanupExtras = [
    `  if (!${attached}) return;`,
    `  ${attached} = false;`,
    ...asState(slice.cleanup.body, names)
  ];
  if (slice.cleanup.cancelInflight) cleanupExtras.push(`  ${inflight} = 0;`);
  const stepActions = slice.steps
    .map((step) => {
      const body = [`  if (!${attached}) return;`, ...asState(step.body, names)];
      return `export const ${step.name} = () => {\n${body.join('\n')}\n};`;
    })
    .join('\n\n');
  const resolveExtras = [
    `  if (${inflight} <= 0) return;`,
    `  ${inflight} = ${inflight} - 1;`,
    ...writes.before,
    ...wrapApply(asState(slice.resolve.body, names), names),
    `  if (!${attached} && (${writes.changed})) ${late} = 1;`
  ];
  return [
    `let ${attached} = true;`,
    ...declared(slice.cells),
    `let ${inflight} = 0;`,
    `let ${late} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    `export const ${slice.cleanup.name} = () => {\n${cleanupExtras.join('\n')}\n};`,
    '',
    `export const ${slice.resolve.name} = () => {\n${resolveExtras.join('\n')}\n};`,
    '',
    ...(stepActions ? [stepActions, ''] : []),
    ...(toggles ? [toggles, ''] : []),
    `export const noLateAfterDestroy = () => ${late} === 0;`,
    ''
  ].join('\n');
}

function slotsOf(bounds: Bounds): number {
  return Math.max(1, cap(bounds, 'inflight'));
}

function slotCell(cells: ModelCell[], name: string, slot: number): string {
  return obs(cells, `${name}_${slot}`);
}

function slotDecls(cells: ModelCell[], locals: ModelCell[], slots: number, extras: string[]): string[] {
  const lines: string[] = [];
  for (let slot = 0; slot < slots; slot++) {
    lines.push(`let ${slotCell(cells, 'live', slot)} = false;`);
    for (const extra of extras) lines.push(`let ${slotCell(cells, extra, slot)} = ${extra === 'edited' || extra === 'live' ? 'false' : '0'};`);
    for (const local of locals) lines.push(`let ${slotCell(cells, local.name, slot)} = ${local.init};`);
  }
  return lines;
}

function occupySlot(cells: ModelCell[], locals: ModelCell[], slots: number, extras: Array<[string, string]>): string[] {
  const lines: string[] = [];
  for (let slot = 0; slot < slots; slot++) {
    const live = slotCell(cells, 'live', slot);
    lines.push(`${slot === 0 ? '  if' : '  else if'} (!${live}) {`);
    lines.push(`    ${live} = true;`);
    for (const [name, value] of extras) lines.push(`    ${slotCell(cells, name, slot)} = ${value};`);
    for (const local of locals) lines.push(`    ${slotCell(cells, local.name, slot)} = ${local.name};`);
    lines.push('  }');
  }
  return lines;
}

function restoreLocals(cells: ModelCell[], locals: ModelCell[], slot: number): string[] {
  return locals.map((local) => `  ${local.name} = ${slotCell(cells, local.name, slot)};`);
}

function resolveName(base: string, slot: number): string {
  return slot === 0 ? base : `${base}_${slot}`;
}

function abortReset(cells: ModelCell[]): string[] {
  const names = new Set(cells.map((cell) => cell.name));
  const flag = names.has('obs_aborted')
    ? 'obs_aborted'
    : [...names].find((name) => /^_+obs_aborted$/.test(name)) ?? (names.has('aborted') ? 'aborted' : undefined);
  return flag ? [`  ${flag} = false;`] : [];
}

function bumpedWriteCells(slice: Extract<FlowSlice, { kind: 'stale-write' }>): string[] {
  const locals = new Set(slice.start.reinit.map((cell) => cell.name));
  const found = new Set<string>();
  const lines = [...slice.start.body, ...slice.editors.flatMap((editor) => editor.body), ...slice.cells.map((cell) => cell.init)];
  for (const line of lines) {
    for (const part of line.split('\n')) {
      const bump = part.match(/if \(([A-Za-z_$][\w$]*) < \d+\) \1 = \1 \+ /);
      if (bump?.[1] && !locals.has(bump[1])) found.add(bump[1]);
    }
  }
  return [...found];
}

function emitStale(slice: Extract<FlowSlice, { kind: 'stale-write' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const inflight = obs(slice.cells, 'inflight');
  const stale = obs(slice.cells, 'stale');
  const slots = slotsOf(slice.bounds);
  const locals = slice.start.reinit;
  const genCap = cap(slice.bounds, 'gen');
  const gens = bumpedWriteCells(slice);
  const startExtras = [
    `  if (${inflight} >= ${slots}) return;`,
    ...gens.map((name) => `  if (${name} >= ${genCap}) return;`),
    ...abortReset(slice.cells),
    ...locals.map((cell) => `  ${cell.name} = ${cell.init};`),
    ...asState(slice.start.body, names),
    ...occupySlot(slice.cells, locals, slots, [['edited', 'false']]),
    `  ${inflight} = ${inflight} + 1;`
  ];
  const editors = slice.editors
    .map((editor) => {
      const marks = Array.from({ length: slots }, (_, slot) => {
        const live = slotCell(slice.cells, 'live', slot);
        const edited = slotCell(slice.cells, 'edited', slot);
        return `  if (${live}) ${edited} = true;`;
      });
      const body = [...gens.map((name) => `  if (${name} >= ${genCap}) return;`), ...asState(editor.body, names), ...marks];
      let editorName = editor.name;
      while (names.has(editorName)) editorName = `${editorName}Action`;
      return `export const ${editorName} = () => {\n${body.join('\n')}\n};`;
    })
    .join('\n\n');
  const resolves = Array.from({ length: slots }, (_, slot) => {
    const live = slotCell(slice.cells, 'live', slot);
    const edited = slotCell(slice.cells, 'edited', slot);
    const written = [
      ...new Set([
        slice.cellName,
        ...writtenPaths(slice.resolve.body).filter((name) => (name.split(/[.\[]/)[0] ?? name) === slice.cellName)
      ])
    ].filter((name) => names.has(name.split(/[.\[]/)[0] ?? name));
    const body = [
      `  if (!${live}) return;`,
      `  ${live} = false;`,
      `  ${inflight} = ${inflight} - 1;`,
      ...restoreLocals(slice.cells, locals, slot),
      ...snapshotWrites(written).before,
      ...wrapApply(asState(slice.resolve.body, names), names),
      `  if ((${snapshotWrites(written).changed}) && ${edited}) ${stale} = 1;`
    ];
    return `export const ${resolveName(slice.resolve.name, slot)} = () => {\n${body.join('\n')}\n};`;
  }).join('\n\n');
  return [
    ...declared(slice.cells),
    `let ${inflight} = 0;`,
    ...slotDecls(slice.cells, locals, slots, ['edited']),
    `let ${stale} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    editors,
    '',
    resolves,
    '',
    `export const noStaleOverwrite = () => ${stale} === 0;`,
    ''
  ].join('\n');
}

function bumpedModuleCells(slice: Extract<FlowSlice, { kind: 'stale-nav' }>): string[] {
  const locals = new Set(slice.start.reinit.map((cell) => cell.name));
  const found = new Set<string>();
  for (const line of slice.start.body) {
    for (const part of line.split('\n')) {
      const bump = part.match(/if \(([A-Za-z_$][\w$]*) < \d+\) \1 = \1 \+ /);
      if (bump?.[1] && !locals.has(bump[1])) found.add(bump[1]);
      const assign = part.match(/^\s*([A-Za-z_$][\w$]*) = \1 \+ /);
      if (assign?.[1] && !locals.has(assign[1])) found.add(assign[1]);
    }
  }
  return [...found];
}

function emitNav(slice: Extract<FlowSlice, { kind: 'stale-nav' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const nav = obs(slice.cells, 'nav');
  const inflight = obs(slice.cells, 'inflight');
  const stale = obs(slice.cells, 'stale');
  const inflightCap = cap(slice.bounds, 'inflight');
  const slots = inflightCap + cap(slice.bounds, 'nav');
  const locals = slice.start.reinit;
  const writes = snapshotWrites(assignedNames(slice.resolve.body).filter((name) => names.has(name)));
  const genCap = cap(slice.bounds, 'gen');
  const gens = bumpedModuleCells(slice);
  const startBody = [
    ...locals.map((cell) => `  ${cell.name} = ${cell.init};`),
    ...asState(slice.start.body, names),
    ...occupySlot(slice.cells, locals, slots, [['loadNav', nav]]),
    `  ${inflight} = ${inflight} + 1;`
  ];
  const startExtras = [
    `  if (${inflight} >= ${inflightCap}) return;`,
    ...gens.map((name) => `  if (${name} >= ${genCap}) return;`),
    ...startBody
  ];
  const navigateBody = [
    `  if (${nav} >= ${cap(slice.bounds, 'nav')}) return;`,
    `  ${nav} = ${nav} + 1;`,
    `  if (${inflight} >= ${slots}${gens.map((name) => ` || ${name} >= ${genCap}`).join('')}) {`,
    ...gens.map((name) => `    ${name} = ${name} + 1;`),
    '    return;',
    '  }',
    ...startBody
  ];
  const resolves = Array.from({ length: slots }, (_, slot) => {
    const live = slotCell(slice.cells, 'live', slot);
    const loadNav = slotCell(slice.cells, 'loadNav', slot);
    const body = [
      `  if (!${live}) return;`,
      `  ${live} = false;`,
      `  ${inflight} = ${inflight} - 1;`,
      ...restoreLocals(slice.cells, locals, slot),
      ...writes.before,
      ...wrapApply(asState(slice.resolve.body, names), names),
      `  if (${loadNav} !== ${nav} && (${writes.changed})) ${stale} = 1;`
    ];
    return `export const ${resolveName(slice.resolve.name, slot)} = () => {\n${body.join('\n')}\n};`;
  }).join('\n\n');
  return [
    ...declared(slice.cells),
    `let ${nav} = 0;`,
    `let ${inflight} = 0;`,
    ...slotDecls(slice.cells, locals, slots, ['loadNav']),
    `let ${stale} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    `export const ${slice.navigate.name} = () => {\n${navigateBody.join('\n')}\n};`,
    '',
    resolves,
    '',
    `export const noStaleNavApply = () => ${stale} === 0;`,
    ''
  ].join('\n');
}

function emitForm(slice: Extract<FlowSlice, { kind: 'form-half-apply' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const watch = slice.watch.filter((name) => names.has(name));
  const inflight = obs(slice.cells, 'inflight');
  const halfApply = obs(slice.cells, 'halfApply');
  const slots = slotsOf(slice.bounds);
  const locals = slice.start.reinit;
  const startExtras = [
    `  if (${inflight} >= ${slots}) return;`,
    ...locals.map((cell) => `  ${cell.name} = ${cell.init};`),
    ...asState(slice.start.body, names),
    ...occupySlot(slice.cells, locals, slots, []),
    `  ${inflight} = ${inflight} + 1;`
  ];
  const before = watch.map((name) => `  const before_${name} = ${name};`);
  const changed = watch.map((name) => `(${name} !== before_${name})`);
  const partial =
    changed.length >= 2 ? `(${changed.join(' || ')}) && !(${changed.join(' && ')})` : 'false';
  const resolveInner = asState(slice.resolve.body, names).map((line) => `    ${line.trim()}`);
  const resolves = Array.from({ length: slots }, (_, slot) => {
    const live = slotCell(slice.cells, 'live', slot);
    return [
      `export const ${resolveName(slice.resolve.name, slot)} = () => {`,
      `  if (!${live}) return;`,
      `  ${live} = false;`,
      `  ${inflight} = ${inflight} - 1;`,
      ...restoreLocals(slice.cells, locals, slot),
      ...before,
      ...wrapApply(resolveInner, names).slice(0, -1),
      '  try {',
      `  ${wrapApply(resolveInner, names).at(-1)?.trim() ?? 'apply();'}`,
      '  } catch {',
      `    if (${partial}) ${halfApply} = 1;`,
      '    throw new Error("fail");',
      '  }',
      `  if (${partial}) ${halfApply} = 1;`,
      '};'
    ].join('\n');
  }).join('\n\n');
  return [
    ...declared(slice.cells),
    `let ${inflight} = 0;`,
    ...slotDecls(slice.cells, locals, slots, []),
    `let ${halfApply} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    resolves,
    '',
    `export const noHalfAppliedForm = () => ${halfApply} === 0;`,
    ''
  ].join('\n');
}

export function emitTlaTs(slice: FlowSlice): string {
  if (slice.kind === 'lifecycle-async') return emitLifecycle(slice);
  if (slice.kind === 'stale-write') return emitStale(slice);
  if (slice.kind === 'stale-nav') return emitNav(slice);
  return emitForm(slice);
}

export function invariantOf(slice: FlowSlice): string {
  if (slice.kind === 'lifecycle-async') return 'noLateAfterDestroy';
  if (slice.kind === 'stale-write') return 'noStaleOverwrite';
  if (slice.kind === 'stale-nav') return 'noStaleNavApply';
  return 'noHalfAppliedForm';
}
