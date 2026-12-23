export type TraceValue = string | number | boolean | null;

export type TraceObservation = {
  action?: string;
  state: Record<string, TraceValue>;
};

export type ModelFamily = {
  id: string;
  dir: string;
  module: string;
  cfg: string;
  invariants: string[];
};

export type TraceStep = {
  action?: string;
  state: Record<string, TraceValue> | TraceValue[];
};

export type CheckVerdict = {
  status: 'ok' | 'invariant' | 'mismatch' | 'error';
  name?: string;
  exit: number;
  message?: string;
  trace?: TraceStep[];
  failed?: TraceObservation;
  nearest?: Array<{ action: string; differs: Array<{ var: string; observed: TraceValue; expected: TraceValue }> }>;
};

export type VerifyVerdict =
  | 'CONFIRMED_BUG'
  | 'NEEDS_RUNTIME_CHECK'
  | 'FALSE_POSITIVE_RULED_OUT'
  | 'VERIFIED_AT_BOUNDS'
  | 'OUT_OF_SCOPE';

export type HazardKind =
  | 'async-onmount-cleanup'
  | 'effect-cycle'
  | 'effect-async-no-cancel'
  | 'attach-async-no-cancel'
  | 'onmount-async-no-cancel'
  | 'stale-async-write'
  | 'effect-cleanup-stale-ref'
  | 'create-subscriber-lifecycle'
  | 'derived-side-effect'
  | 'kit-redirect-swallowed'
  | 'kit-shared-module-state'
  | 'kit-async-beforenavigate'
  | 'kit-stale-load'
  | 'module-ssr-leak'
  | 'form-half-apply';

export type HazardFinding = {
  file: string;
  line: number;
  column?: number;
  hazard: HazardKind;
  contract: string;
  verdict: VerifyVerdict;
  message: string;
  evidence?: string;
  engine?: 'tla-ts' | 'ast';
  trace?: TraceStep[];
  bounds?: Record<string, number>;
};
