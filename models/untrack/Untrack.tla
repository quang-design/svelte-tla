---- MODULE Untrack ----
EXTENDS Integers

\* svelte: src/internal/client/runtime.js:1562 untrack
\* svelte: src/internal/client/runtime.js:1271 active_reaction !== null && !untracking
\* svelte: src/internal/client/reactivity/effects.js:191 effect_tracking
\* svelte: src/internal/client/reactivity/deriveds.js:71 derived

CONSTANTS MaxN, MaxRuns

VARIABLES tracked, ignored, runs, dirty, lastT, lastI, read, ignoredOnly, cleanAtIgnored,
          dRuns, dDirty, dRead, dLastT, dLastI

Never == -1

vars == <<tracked, ignored, runs, dirty, lastT, lastI, read, ignoredOnly, cleanAtIgnored,
          dRuns, dDirty, dRead, dLastT, dLastI>>

Init ==
  /\ tracked = 0
  /\ ignored = 0
  /\ runs = 0
  /\ dirty = TRUE
  /\ lastT = Never
  /\ lastI = Never
  /\ read = FALSE
  /\ ignoredOnly = FALSE
  /\ cleanAtIgnored = FALSE
  /\ dRuns = 0
  /\ dDirty = TRUE
  /\ dRead = FALSE
  /\ dLastT = Never
  /\ dLastI = Never

WriteTracked(v) ==
  /\ v \in 0..MaxN
  /\ v /= tracked
  /\ tracked' = v
  /\ dirty' = TRUE
  /\ dDirty' = TRUE
  /\ ignoredOnly' = FALSE
  /\ cleanAtIgnored' = FALSE
  /\ UNCHANGED <<ignored, runs, lastT, lastI, read, dRuns, dRead, dLastT, dLastI>>

WriteIgnored(v) ==
  /\ v \in 0..MaxN
  /\ ignored' = v
  /\ ignoredOnly' = TRUE
  /\ cleanAtIgnored' = ~dirty
  /\ UNCHANGED <<tracked, runs, dirty, lastT, lastI, read, dRuns, dDirty, dRead, dLastT, dLastI>>

Flush ==
  /\ dirty
  /\ runs < MaxRuns
  /\ runs' = runs + 1
  /\ lastT' = tracked
  /\ lastI' = ignored
  /\ dirty' = FALSE
  /\ read' = TRUE
  /\ ignoredOnly' = FALSE
  /\ cleanAtIgnored' = FALSE
  /\ UNCHANGED <<tracked, ignored, dRuns, dDirty, dRead, dLastT, dLastI>>

ReadDerived ==
  /\ dRuns < MaxRuns
  /\ IF dDirty \/ ~dRead
       THEN /\ dRuns' = dRuns + 1
            /\ dLastT' = tracked
            /\ dLastI' = ignored
            /\ dDirty' = FALSE
            /\ dRead' = TRUE
       ELSE UNCHANGED <<dRuns, dLastT, dLastI, dDirty, dRead>>
  /\ UNCHANGED <<tracked, ignored, runs, dirty, lastT, lastI, read, ignoredOnly, cleanAtIgnored>>

Next ==
  \/ \E v \in 0..MaxN : WriteTracked(v)
  \/ \E v \in 0..MaxN : WriteIgnored(v)
  \/ Flush
  \/ ReadDerived

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ tracked \in 0..MaxN
  /\ ignored \in 0..MaxN
  /\ runs \in 0..MaxRuns
  /\ dirty \in BOOLEAN
  /\ lastT \in (0..MaxN) \cup {Never}
  /\ lastI \in (0..MaxN) \cup {Never}
  /\ read \in BOOLEAN
  /\ ignoredOnly \in BOOLEAN
  /\ cleanAtIgnored \in BOOLEAN
  /\ dRuns \in 0..MaxRuns
  /\ dDirty \in BOOLEAN
  /\ dRead \in BOOLEAN
  /\ dLastT \in (0..MaxN) \cup {Never}
  /\ dLastI \in (0..MaxN) \cup {Never}

IgnoredDoesNotSubscribe ==
  ignoredOnly /\ cleanAtIgnored => ~dirty

CleanSeesLatest ==
  ~dirty /\ read => lastT = tracked

FlushSeesIgnored ==
  ~dirty /\ read /\ ~ignoredOnly => lastI = ignored

UnreadZero ==
  ~read => runs = 0

DerivedUnreadZero ==
  ~dRead => dRuns = 0

DerivedCleanSeesLatest ==
  dRead /\ ~dDirty => dLastT = tracked

DerivedUnreadDirty ==
  ~dRead => dDirty
====
