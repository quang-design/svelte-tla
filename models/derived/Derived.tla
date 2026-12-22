---- MODULE Derived ----
EXTENDS Integers

CONSTANTS MaxN, MaxRuns

VARIABLES
  src, runCount, cached, dirty, read, writes,
  a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun

Never == -1

vars ==
  <<src, runCount, cached, dirty, read, writes,
    a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun>>

Init ==
  /\ src = 1
  /\ runCount = 0
  /\ cached = Never
  /\ dirty = TRUE
  /\ read = FALSE
  /\ writes = 0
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

WriteSrc(v) ==
  /\ v \in 0..MaxN
  /\ writes < MaxRuns
  /\ src' = v
  /\ dirty' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<runCount, cached, read, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun>>

ReadDerived ==
  /\ runCount < MaxRuns
  /\ IF dirty \/ ~read
       THEN /\ runCount' = runCount + 1
            /\ cached' = src * 2
            /\ dirty' = FALSE
            /\ read' = TRUE
       ELSE UNCHANGED <<runCount, cached, dirty, read>>
  /\ UNCHANGED <<src, writes, a, aGen, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun>>

WriteA ==
  /\ aGen < MaxRuns
  /\ a' = 1 - a
  /\ aGen' = aGen + 1
  /\ UNCHANGED <<src, runCount, cached, dirty, read, writes, b, c, sink, bGen, cGen, sinkGen, bRun, cRun, sinkRun>>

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
  /\ UNCHANGED <<src, runCount, cached, dirty, read, writes, a, aGen>>

Next ==
  \/ \E v \in 0..MaxN : WriteSrc(v)
  \/ ReadDerived
  \/ WriteA
  \/ ReadSink

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ src \in 0..MaxN
  /\ runCount \in 0..MaxRuns
  /\ cached \in (0..(MaxN * 2)) \cup {Never}
  /\ dirty \in BOOLEAN
  /\ read \in BOOLEAN
  /\ writes \in 0..MaxRuns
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

UnreadZero ==
  ~read => runCount = 0

CacheHit ==
  read /\ ~dirty => cached = src * 2

RunBound ==
  runCount <= writes + 1

GlitchFree ==
  sinkGen = aGen => sink = (a + 1) + (a + 2)

SameGeneration ==
  sinkGen = aGen => (bGen = aGen /\ cGen = aGen)
====
