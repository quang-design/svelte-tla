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
