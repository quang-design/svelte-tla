import type { Bounds, FlowSlice, ModelCell } from './ir.ts';

function cap(bounds: Bounds, name: 'inflight' | 'nav' | 'gen'): number {
  if (name === 'inflight') return bounds.maxInflight;
  if (name === 'nav') return bounds.maxNav;
  return bounds.maxGen;
}

function declared(cells: ModelCell[]): string[] {
  return cells.map((cell) => `let ${cell.name} = ${cell.init};`);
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
  const names = writes.filter((name) => !name.includes('.'));
  if (names.length === 0) return { before: [], changed: 'true' };
  return {
    before: names.map((name) => `  const before_${name} = ${name};`),
    changed: names.map((name) => `${name} !== before_${name}`).join(' || ')
  };
}

function writtenCells(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): Set<string> {
  const names = new Set<string>();
  for (const action of [slice.start, slice.cleanup, slice.resolve]) {
    for (const line of action.body) {
      const match = line.match(/^\s*([A-Za-z_$][\w$]*)\s*=/);
      if (match?.[1]) names.add(match[1]);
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

function wrapApply(body: string[]): string[] {
  return ['  const apply = () => {', ...body.map((line) => (line.startsWith('  ') ? `  ${line}` : `    ${line}`)), '  };', '  apply();'];
}

function assignedNames(lines: string[]): string[] {
  const names = new Set<string>();
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_$][\w$]*)\s*=/);
    if (match?.[1]) names.add(match[1]);
  }
  return [...names];
}

function emitLifecycle(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const writes = snapshotWrites(slice.writes);
  const written = writtenCells(slice);
  const attached = obs(slice.cells, 'attached');
  const inflight = obs(slice.cells, 'inflight');
  const late = obs(slice.cells, 'late');
  const toggles = slice.cells
    .filter((cell) => (cell.init === 'true' || cell.init === 'false') && !written.has(cell.name))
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
  const resolveExtras = [
    `  if (${inflight} <= 0) return;`,
    `  ${inflight} = ${inflight} - 1;`,
    ...writes.before,
    ...wrapApply(asState(slice.resolve.body, names)),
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
    ...(toggles ? [toggles, ''] : []),
    `export const noLateAfterDestroy = () => ${late} === 0;`,
    ''
  ].join('\n');
}

function emitStale(slice: Extract<FlowSlice, { kind: 'stale-write' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const inflight = obs(slice.cells, 'inflight');
  const edited = obs(slice.cells, 'edited');
  const stale = obs(slice.cells, 'stale');
  const startExtras = [
    `  if (${inflight} >= ${cap(slice.bounds, 'inflight')}) return;`,
    `  if (${inflight} === 0) ${edited} = false;`,
    ...abortReset(slice.cells),
    ...slice.start.reinit.map((cell) => `  ${cell.name} = ${cell.init};`),
    ...asState(slice.start.body, names),
    `  ${inflight} = ${inflight} + 1;`
  ];
  const editors = slice.editors
    .map((editor) => {
      const body = [...asState(editor.body, names), `  if (${inflight} > 0) ${edited} = true;`];
      return `export const ${editor.name} = () => {\n${body.join('\n')}\n};`;
    })
    .join('\n\n');
  const resolveExtras = [
    `  if (${inflight} <= 0) return;`,
    `  ${inflight} = ${inflight} - 1;`,
    `  const before = ${slice.cellName};`,
    ...wrapApply(asState(slice.resolve.body, names)),
    `  if (${slice.cellName} !== before && ${edited}) ${stale} = 1;`
  ];
  return [
    ...declared(slice.cells),
    `let ${inflight} = 0;`,
    `let ${edited} = false;`,
    `let ${stale} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    editors,
    '',
    `export const ${slice.resolve.name} = () => {\n${resolveExtras.join('\n')}\n};`,
    '',
    `export const noStaleOverwrite = () => ${stale} === 0;`,
    ''
  ].join('\n');
}

function abortReset(cells: ModelCell[]): string[] {
  const flag = cells.find((cell) => cell.name === 'aborted' || cell.name.endsWith('aborted'));
  return flag ? [`  ${flag.name} = false;`] : [];
}

function bumpedModuleCells(slice: Extract<FlowSlice, { kind: 'stale-nav' }>): string[] {
  const locals = new Set(slice.start.reinit.map((cell) => cell.name));
  const found = new Set<string>();
  for (const line of slice.start.body) {
    const bump = line.match(/if \(([A-Za-z_$][\w$]*) < \d+\) \1 = \1 \+ /);
    if (bump?.[1] && !locals.has(bump[1])) found.add(bump[1]);
    const assign = line.match(/^\s*([A-Za-z_$][\w$]*) = \1 \+ /);
    if (assign?.[1] && !locals.has(assign[1])) found.add(assign[1]);
  }
  return [...found];
}

function emitNav(slice: Extract<FlowSlice, { kind: 'stale-nav' }>): string {
  const names = new Set(slice.cells.map((cell) => cell.name));
  const nav = obs(slice.cells, 'nav');
  const loadNav = obs(slice.cells, 'loadNav');
  const inflight = obs(slice.cells, 'inflight');
  const stale = obs(slice.cells, 'stale');
  const writes = snapshotWrites(assignedNames(slice.resolve.body).filter((name) => names.has(name)));
  const genCap = cap(slice.bounds, 'gen');
  const startExtras = [
    `  if (${inflight} >= ${cap(slice.bounds, 'inflight')}) return;`,
    `  ${loadNav} = ${nav};`,
    ...slice.start.reinit.map((cell) => `  ${cell.name} = ${cell.init};`),
    ...asState(slice.start.body, names),
    `  ${inflight} = ${inflight} + 1;`
  ];
  const resolveExtras = [
    `  if (${inflight} <= 0) return;`,
    `  ${inflight} = ${inflight} - 1;`,
    ...writes.before,
    ...wrapApply(asState(slice.resolve.body, names)),
    `  if (${loadNav} !== ${nav} && (${writes.changed})) ${stale} = 1;`
  ];
  const navigateBumps = bumpedModuleCells(slice).map(
    (name) => `  if (${name} < ${genCap}) ${name} = ${name} + 1;`
  );
  return [
    ...declared(slice.cells),
    `let ${nav} = 0;`,
    `let ${loadNav} = 0;`,
    `let ${inflight} = 0;`,
    `let ${stale} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    `export const ${slice.navigate.name} = () => {\n  if (${nav} >= ${cap(slice.bounds, 'nav')}) return;\n  ${nav} = ${nav} + 1;\n${navigateBumps.join('\n')}${navigateBumps.length ? '\n' : ''}};`,
    '',
    `export const ${slice.resolve.name} = () => {\n${resolveExtras.join('\n')}\n};`,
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
  const startExtras = [
    `  if (${inflight} >= ${cap(slice.bounds, 'inflight')}) return;`,
    ...slice.start.reinit.map((cell) => `  ${cell.name} = ${cell.init};`),
    ...asState(slice.start.body, names),
    `  ${inflight} = ${inflight} + 1;`
  ];
  const before = watch.map((name) => `  const before_${name} = ${name};`);
  const changed = watch.map((name) => `(${name} !== before_${name})`);
  const partial =
    changed.length >= 2 ? `(${changed.join(' || ')}) && !(${changed.join(' && ')})` : 'false';
  const resolveInner = asState(slice.resolve.body, names).map((line) => `    ${line.trim()}`);
  return [
    ...declared(slice.cells),
    `let ${inflight} = 0;`,
    `let ${halfApply} = 0;`,
    '',
    `export const ${slice.start.name} = () => {\n${startExtras.join('\n')}\n};`,
    '',
    `export const ${slice.resolve.name} = () => {`,
    `  if (${inflight} <= 0) return;`,
    `  ${inflight} = ${inflight} - 1;`,
    ...before,
    '  const apply = () => {',
    ...resolveInner,
    '  };',
    '  apply();',
    `  if (${partial}) ${halfApply} = 1;`,
    '};',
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
