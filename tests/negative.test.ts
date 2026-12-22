import { describe, expect, it } from 'bun:test';
import { conformFamilyId } from '../src/checker.ts';
import type { TraceObservation } from '../src/types.ts';

function failed(verdict: { status: string }): boolean {
  return verdict.status === 'mismatch' || verdict.status === 'invariant';
}

describe('negative', () => {
  it('rejects a state trace that skips flush after a write', () => {
    const trace: TraceObservation[] = [
      {
        state: {
          value: 0,
          pending: false,
          effectRuns: 0,
          seen: -2,
          flushes: 0,
          writes: 0,
          justFlushed: false,
          nanWrites: 0,
          nanSeen: 0,
          seenWrites: 0
        }
      },
      {
        action: 'Flush',
        state: {
          value: 0,
          pending: false,
          effectRuns: 1,
          seen: 0,
          flushes: 1,
          writes: 0,
          justFlushed: true,
          nanWrites: 0,
          nanSeen: 0,
          seenWrites: 0
        }
      },
      {
        action: 'Write',
        state: {
          value: 1,
          pending: true,
          effectRuns: 1,
          seen: 0,
          flushes: 1,
          writes: 1,
          justFlushed: false,
          nanWrites: 0,
          nanSeen: 0,
          seenWrites: 0
        }
      },
      {
        action: 'Flush',
        state: {
          value: 1,
          pending: true,
          effectRuns: 2,
          seen: 1,
          flushes: 2,
          writes: 1,
          justFlushed: true,
          nanWrites: 0,
          nanSeen: 0,
          seenWrites: 1
        }
      }
    ];
    expect(failed(conformFamilyId('state', trace))).toBe(true);
  });

  it('rejects an effect trace with effect before pre', () => {
    const trace: TraceObservation[] = [
      {
        state: {
          n: 0,
          alive: true,
          dirty: true,
          preRuns: 1,
          effectRuns: 0,
          preCleans: 0,
          effectCleans: 0,
          lastN: -1,
          order: 0
        }
      },
      {
        action: 'Flush',
        state: {
          n: 0,
          alive: true,
          dirty: false,
          preRuns: 1,
          effectRuns: 1,
          preCleans: 0,
          effectCleans: 0,
          lastN: 0,
          order: 2
        }
      }
    ];
    expect(failed(conformFamilyId('effect', trace))).toBe(true);
  });

  it('rejects untrack that dirties on an ignored write', () => {
    const trace: TraceObservation[] = [
      {
        state: {
          tracked: 0,
          ignored: 0,
          runs: 0,
          dirty: true,
          lastT: -1,
          lastI: -1,
          read: false,
          ignoredOnly: false,
          cleanAtIgnored: false
        }
      },
      {
        action: 'Flush',
        state: {
          tracked: 0,
          ignored: 0,
          runs: 1,
          dirty: false,
          lastT: 0,
          lastI: 0,
          read: true,
          ignoredOnly: false,
          cleanAtIgnored: false
        }
      },
      {
        action: 'WriteIgnored',
        state: {
          tracked: 0,
          ignored: 1,
          runs: 1,
          dirty: true,
          lastT: 0,
          lastI: 0,
          read: true,
          ignoredOnly: true,
          cleanAtIgnored: true,
          dRuns: 0,
          dDirty: true,
          dRead: false,
          dLastT: -1,
          dLastI: -1
        }
      }
    ];
    expect(failed(conformFamilyId('untrack', trace))).toBe(true);
  });

  it('rejects createSubscriber start without a tracking reader', () => {
    const trace: TraceObservation[] = [
      {
        state: {
          readers: 0,
          starts: 0,
          stops: 0,
          pendingStop: false,
          value: 0,
          runs: 0,
          dirty: false,
          started: false,
          untracked: false
        }
      },
      {
        action: 'UntrackedRead',
        state: {
          readers: 0,
          starts: 1,
          stops: 0,
          pendingStop: false,
          value: 0,
          runs: 0,
          dirty: false,
          started: true,
          untracked: true
        }
      }
    ];
    expect(failed(conformFamilyId('create-subscriber', trace))).toBe(true);
  });

  it('rejects onMount cleanup without a mount run', () => {
    const trace: TraceObservation[] = [
      { state: { mounted: false, runs: 0, cleans: 0, asyncFn: false, kept: false, asyncSkips: 0 } },
      { action: 'Unmount', state: { mounted: false, runs: 0, cleans: 1, asyncFn: false, kept: false, asyncSkips: 0 } }
    ];
    expect(failed(conformFamilyId('on-mount', trace))).toBe(true);
  });

  it('rejects a derived unread run', () => {
    const trace: TraceObservation[] = [
      {
        state: {
          src: 1,
          runCount: 0,
          cached: -1,
          status: 1,
          read: false,
          writes: 0
        }
      },
      {
        action: 'WriteSrc',
        state: {
          src: 0,
          runCount: 1,
          cached: -1,
          status: 1,
          read: false,
          writes: 1
        }
      }
    ];
    expect(failed(conformFamilyId('derived', trace))).toBe(true);
  });
});
