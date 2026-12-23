import type { Bounds, FlowSlice } from './ir.ts';

function cap(name: string, bounds: Bounds): string {
  if (name === 'gen') return String(bounds.maxGen);
  if (name === 'inflight') return String(bounds.maxInflight);
  if (name === 'nav') return String(bounds.maxNav);
  return '2';
}

function emitLifecycle(slice: Extract<FlowSlice, { kind: 'lifecycle-async' }>): string {
  const unknown = slice.asyncStarts.some((start) => start.kind === 'unknown-external');
  const unmount = slice.cancelGate
    ? `export const unmountStrong = () => {
  if (!mounted) return;
  mounted = false;
  cancelled = true;
};`
    : `export const unmountWeak = () => {
  if (!mounted) return;
  mounted = false;
};`;
  const unknownActions = unknown
    ? `
export const unknownAsyncStart = () => {
  if (!mounted) return;
  if (inflight >= ${cap('inflight', slice.bounds)}) return;
  inflight = inflight + 1;
};

export const unknownAsyncResolve = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
  if (cancelled) return;
  if (!mounted) late = 1;
};
`
    : '';
  return `let mounted = true;
let cancelled = false;
let inflight = 0;
let late = 0;
let value = 0;

export const startAsync = () => {
  if (!mounted) return;
  if (inflight >= ${cap('inflight', slice.bounds)}) return;
  inflight = inflight + 1;
};

${unmount}

export const resolveAsync = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
  if (cancelled) return;
  value = 1;
  if (!mounted) late = 1;
};
${unknownActions}
export const noLateAfterDestroy = () => late === 0;
`;
}

function emitStaleWrite(slice: Extract<FlowSlice, { kind: 'stale-write' }>): string {
  const resolve = slice.hasGenerationGuard
    ? `export const resolveAsync = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
  if (token !== gen || editing) return;
  value = 2;
};`
    : `export const resolveAsync = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
  value = 2;
  if (editing) stale = 1;
};`;
  return `let gen = 0;
let token = 0;
let inflight = 0;
let editing = false;
let value = 0;
let stale = 0;

export const startAsync = () => {
  if (inflight >= ${cap('inflight', slice.bounds)}) return;
  inflight = inflight + 1;
  token = gen;
};

export const userEdit = () => {
  editing = true;
  value = 1;
  if (gen < ${cap('gen', slice.bounds)}) gen = gen + 1;
};

${resolve}

export const noStaleOverwrite = () => stale === 0;
`;
}

function emitStaleNav(slice: Extract<FlowSlice, { kind: 'stale-nav' }>): string {
  const resolve = slice.hasTokenGuard
    ? `export const resolveLoad = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
  if (loadToken !== navToken) return;
  appliedToken = loadToken;
};`
    : `export const resolveLoad = () => {
  if (inflight <= 0) return;
  inflight = inflight - 1;
  appliedToken = loadToken;
  if (loadToken !== navToken) stale = 1;
};`;
  return `let navToken = 0;
let appliedToken = 0;
let loadToken = 0;
let inflight = 0;
let stale = 0;

export const startLoad = () => {
  if (inflight >= ${cap('inflight', slice.bounds)}) return;
  inflight = inflight + 1;
  loadToken = navToken;
};

export const navigate = () => {
  if (navToken >= ${cap('nav', slice.bounds)}) return;
  navToken = navToken + 1;
};

${resolve}

export const noStaleNavApply = () => stale === 0;
`;
}

function emitForm(slice: Extract<FlowSlice, { kind: 'form-half-apply' }>): string {
  void slice;
  return `let formPhase = 0;

export const formStart = () => {
  if (formPhase !== 0) return;
  formPhase = 1;
};

export const formFailMid = () => {
  if (formPhase !== 1) return;
  formPhase = 2;
};

export const formCommit = () => {
  if (formPhase !== 1) return;
  formPhase = 3;
};

export const noHalfAppliedForm = () => formPhase !== 2;
`;
}

export function emitTlaTs(slice: FlowSlice): string {
  if (slice.kind === 'lifecycle-async') return emitLifecycle(slice);
  if (slice.kind === 'stale-write') return emitStaleWrite(slice);
  if (slice.kind === 'stale-nav') return emitStaleNav(slice);
  return emitForm(slice);
}

export function invariantOf(slice: FlowSlice): string {
  if (slice.kind === 'lifecycle-async') return 'noLateAfterDestroy';
  if (slice.kind === 'stale-write') return 'noStaleOverwrite';
  if (slice.kind === 'stale-nav') return 'noStaleNavApply';
  return 'noHalfAppliedForm';
}
