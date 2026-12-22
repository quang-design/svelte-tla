---- MODULE State ----
EXTENDS Integers

CONSTANTS MaxN, MaxRuns

VARIABLES value, pending, effectRuns, seen, flushes, writes, justFlushed, nanWrites, nanSeen, seenWrites

NaN == -1
Never == -2

vars == <<value, pending, effectRuns, seen, flushes, writes, justFlushed, nanWrites, nanSeen, seenWrites>>

Init ==
  /\ value = 0
  /\ pending = FALSE
  /\ effectRuns = 0
  /\ seen = Never
  /\ flushes = 0
  /\ writes = 0
  /\ justFlushed = FALSE
  /\ nanWrites = 0
  /\ nanSeen = 0
  /\ seenWrites = 0

Write(v) ==
  /\ v \in 0..MaxN
  /\ writes < MaxRuns
  /\ IF value = v /\ value /= NaN
       THEN /\ justFlushed' = FALSE
            /\ UNCHANGED <<value, pending, effectRuns, seen, flushes, writes, nanWrites, nanSeen, seenWrites>>
       ELSE /\ value' = v
            /\ pending' = TRUE
            /\ writes' = writes + 1
            /\ justFlushed' = FALSE
            /\ UNCHANGED <<effectRuns, seen, flushes, nanWrites, nanSeen, seenWrites>>

WriteNaN ==
  /\ writes < MaxRuns
  /\ value' = NaN
  /\ pending' = TRUE
  /\ writes' = writes + 1
  /\ justFlushed' = FALSE
  /\ nanWrites' = nanWrites + 1
  /\ UNCHANGED <<effectRuns, seen, flushes, nanSeen, seenWrites>>

WriteNegZero ==
  /\ value = 0
  /\ justFlushed' = FALSE
  /\ UNCHANGED <<value, pending, effectRuns, seen, flushes, writes, nanWrites, nanSeen, seenWrites>>

Flush ==
  /\ flushes < MaxRuns
  /\ flushes' = flushes + 1
  /\ justFlushed' = TRUE
  /\ IF pending \/ effectRuns = 0
       THEN /\ pending' = FALSE
            /\ effectRuns' = effectRuns + 1
            /\ seen' = value
            /\ nanSeen' = nanWrites
            /\ seenWrites' = writes
            /\ UNCHANGED <<value, writes, nanWrites>>
       ELSE UNCHANGED <<value, pending, effectRuns, seen, writes, nanWrites, nanSeen, seenWrites>>

Next ==
  \/ \E v \in 0..MaxN : Write(v)
  \/ WriteNaN
  \/ WriteNegZero
  \/ Flush

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ value \in (0..MaxN) \cup {NaN}
  /\ pending \in BOOLEAN
  /\ effectRuns \in 0..MaxRuns
  /\ seen \in (0..MaxN) \cup {NaN, Never}
  /\ flushes \in 0..MaxRuns
  /\ writes \in 0..MaxRuns
  /\ justFlushed \in BOOLEAN
  /\ nanWrites \in 0..MaxRuns
  /\ nanSeen \in 0..MaxRuns
  /\ seenWrites \in 0..MaxRuns

CleanSeesValue ==
  effectRuns > 0 /\ ~pending => seen = value

PendingMeansChange ==
  pending => (writes /= seenWrites \/ nanWrites /= nanSeen)

FlushDrains ==
  justFlushed => ~pending

NanBump ==
  ~pending /\ effectRuns > 0 => nanSeen = nanWrites

BatchOnce ==
  effectRuns <= flushes
====
