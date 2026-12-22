---- MODULE Derived ----
EXTENDS Integers

\* svelte: src/internal/client/constants.js:32 CLEAN
\* svelte: src/internal/client/constants.js:33 DIRTY
\* svelte: src/internal/client/constants.js:34 MAYBE_DIRTY
\* svelte: src/internal/client/reactivity/deriveds.js:71 derived
\* svelte: src/internal/client/reactivity/deriveds.js:72 DERIVED | DIRTY
\* svelte: src/internal/client/reactivity/status.js:18 update_derived_status
\* svelte: src/internal/client/runtime.js:291 is_dirty
\* svelte: src/internal/client/runtime.js:302 DIRTY
\* svelte: src/internal/client/runtime.js:317 dependency.wv !== dv[i]
\* svelte: src/internal/client/runtime.js:609 derived throw
\* svelte: src/internal/client/runtime.js:1425 ERROR_VALUE
\* svelte: src/internal/client/runtime.js:1562 untrack
\* svelte: src/internal/client/reactivity/batch.js:768 MAYBE_DIRTY

CONSTANTS MaxN, MaxRuns

VARIABLES
  src, runCount, cached, status, read, writes, failed,
  useAlt, alt, trackAlt,
  a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun,
  eqA, eqMidRun, eqOutRun, eqRead, eqDirty

Never == -1
Clean == 0
Dirty == 1
MaybeDirty == 2
ThrowSrc == -1

vars ==
  <<src, runCount, cached, status, read, writes, failed,
    useAlt, alt, trackAlt,
    a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun,
    eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

Init ==
  /\ src = 1
  /\ runCount = 0
  /\ cached = Never
  /\ status = Dirty
  /\ read = FALSE
  /\ writes = 0
  /\ failed = FALSE
  /\ useAlt = FALSE
  /\ alt = 0
  /\ trackAlt = FALSE
  /\ a = 1
  /\ aGen = 0
  /\ b = 0
  /\ c = 0
  /\ sink = 0
  /\ bGen = Never
  /\ cGen = Never
  /\ sinkGen = Never
  /\ bRun = 0
  /\ cRun = 0
  /\ sinkRun = 0
  /\ eqA = 0
  /\ eqMidRun = 0
  /\ eqOutRun = 0
  /\ eqRead = FALSE
  /\ eqDirty = TRUE

WriteSrc(v) ==
  /\ v \in 0..MaxN
  /\ writes < MaxRuns
  /\ IF v = src /\ src /= ThrowSrc
       THEN UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>
       ELSE /\ src' = v
            /\ status' = IF ~read THEN Dirty ELSE IF trackAlt THEN status ELSE MaybeDirty
            /\ writes' = writes + 1
            /\ UNCHANGED <<runCount, cached, read, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

WriteThrow ==
  /\ writes < MaxRuns
  /\ IF src = ThrowSrc
       THEN UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>
       ELSE /\ src' = ThrowSrc
            /\ status' = IF ~read THEN Dirty ELSE IF trackAlt THEN status ELSE MaybeDirty
            /\ writes' = writes + 1
            /\ UNCHANGED <<runCount, cached, read, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

WriteAlt(v) ==
  /\ v \in 0..MaxN
  /\ writes < MaxRuns
  /\ IF v = alt
       THEN UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>
       ELSE /\ alt' = v
            /\ status' = IF trackAlt \/ ~read THEN (IF read THEN MaybeDirty ELSE Dirty) ELSE status
            /\ writes' = writes + 1
            /\ UNCHANGED <<src, runCount, cached, read, failed, useAlt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

SetUseAlt(v) ==
  /\ v \in BOOLEAN
  /\ writes < MaxRuns
  /\ IF v = useAlt
       THEN UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>
       ELSE /\ useAlt' = v
            /\ status' = IF read THEN MaybeDirty ELSE Dirty
            /\ writes' = writes + 1
            /\ UNCHANGED <<src, runCount, cached, read, failed, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

ReadDerived ==
  /\ runCount < MaxRuns
  /\ IF status /= Clean \/ ~read
       THEN /\ runCount' = runCount + 1
            /\ read' = TRUE
            /\ status' = Clean
            /\ IF src = ThrowSrc /\ ~useAlt
                 THEN /\ failed' = TRUE
                      /\ cached' = Never
                      /\ trackAlt' = FALSE
                 ELSE /\ failed' = FALSE
                      /\ cached' = IF useAlt THEN alt ELSE src * 2
                      /\ trackAlt' = useAlt
       ELSE UNCHANGED <<runCount, cached, status, read, failed, trackAlt>>
  /\ UNCHANGED <<src, writes, useAlt, alt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

WriteA ==
  /\ aGen < MaxRuns
  /\ a' = 1 - a
  /\ aGen' = aGen + 1
  /\ UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

ReadSink ==
  /\ sinkRun < MaxRuns
  /\ b' = a + 1
  /\ c' = a + 2
  /\ sink' = (a + 1) + (a + 2)
  /\ bGen' = aGen
  /\ cGen' = aGen
  /\ sinkGen' = aGen
  /\ bRun' = IF bGen /= aGen THEN bRun + 1 ELSE bRun
  /\ cRun' = IF cGen /= aGen THEN cRun + 1 ELSE cRun
  /\ sinkRun' = IF sinkGen /= aGen THEN sinkRun + 1 ELSE sinkRun
  /\ UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, eqA, eqMidRun, eqOutRun, eqRead, eqDirty>>

WriteEqA ==
  /\ eqA' = 1 - eqA
  /\ eqDirty' = TRUE
  /\ UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqMidRun, eqOutRun, eqRead>>

ReadEq ==
  /\ eqMidRun < MaxRuns
  /\ IF eqDirty \/ ~eqRead
       THEN /\ eqMidRun' = eqMidRun + 1
            /\ eqOutRun' = IF eqRead THEN eqOutRun ELSE eqOutRun + 1
            /\ eqRead' = TRUE
            /\ eqDirty' = FALSE
       ELSE UNCHANGED <<eqMidRun, eqOutRun, eqRead, eqDirty>>
  /\ UNCHANGED <<src, runCount, cached, status, read, writes, failed, useAlt, alt, trackAlt, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun, eqA>>

Next ==
  \/ \E v \in 0..MaxN : WriteSrc(v)
  \/ WriteThrow
  \/ \E v \in 0..MaxN : WriteAlt(v)
  \/ \E v \in BOOLEAN : SetUseAlt(v)
  \/ ReadDerived
  \/ WriteA
  \/ ReadSink
  \/ WriteEqA
  \/ ReadEq

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ src \in (0..MaxN) \cup {ThrowSrc}
  /\ runCount \in 0..MaxRuns
  /\ cached \in (0..(MaxN * 2)) \cup {Never}
  /\ status \in {Clean, Dirty, MaybeDirty}
  /\ read \in BOOLEAN
  /\ writes \in 0..MaxRuns
  /\ failed \in BOOLEAN
  /\ useAlt \in BOOLEAN
  /\ alt \in 0..MaxN
  /\ trackAlt \in BOOLEAN
  /\ a \in 0..1
  /\ aGen \in 0..MaxRuns
  /\ b \in 0..(MaxN + 1)
  /\ c \in 0..(MaxN + 2)
  /\ sink \in 0..((MaxN + 1) + (MaxN + 2))
  /\ bGen \in (0..MaxRuns) \cup {Never}
  /\ cGen \in (0..MaxRuns) \cup {Never}
  /\ sinkGen \in (0..MaxRuns) \cup {Never}
  /\ bRun \in 0..MaxRuns
  /\ cRun \in 0..MaxRuns
  /\ sinkRun \in 0..MaxRuns
  /\ eqA \in 0..1
  /\ eqMidRun \in 0..MaxRuns
  /\ eqOutRun \in 0..MaxRuns
  /\ eqRead \in BOOLEAN
  /\ eqDirty \in BOOLEAN

UnreadZero ==
  ~read => runCount = 0

CacheHit ==
  read /\ status = Clean /\ ~failed => cached = IF useAlt THEN alt ELSE src * 2

RunBound ==
  runCount <= writes + 1

GlitchFree ==
  sinkGen = aGen => sink = (a + 1) + (a + 2)

SameGeneration ==
  sinkGen = aGen => (bGen = aGen /\ cGen = aGen)

UnreadDirty ==
  ~read => status = Dirty

ThrowCached ==
  failed /\ status = Clean => cached = Never /\ src = ThrowSrc

StaleTrackAlt ==
  read /\ status = Clean /\ ~failed => trackAlt = useAlt

MaybeDirtySkip ==
  eqRead => eqOutRun = 1
====
