---- MODULE Untrack ----
EXTENDS Integers

CONSTANTS MaxN, MaxRuns

VARIABLES tracked, ignored, runs, dirty, lastT, lastI, read, ignoredOnly, cleanAtIgnored

Never == -1

vars == <<tracked, ignored, runs, dirty, lastT, lastI, read, ignoredOnly, cleanAtIgnored>>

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

WriteTracked(v) ==
  /\ v \in 0..MaxN
  /\ v /= tracked
  /\ tracked' = v
  /\ dirty' = TRUE
  /\ ignoredOnly' = FALSE
  /\ cleanAtIgnored' = FALSE
  /\ UNCHANGED <<ignored, runs, lastT, lastI, read>>

WriteIgnored(v) ==
  /\ v \in 0..MaxN
  /\ ignored' = v
  /\ ignoredOnly' = TRUE
  /\ cleanAtIgnored' = ~dirty
  /\ UNCHANGED <<tracked, runs, dirty, lastT, lastI, read>>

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
  /\ UNCHANGED <<tracked, ignored>>

Next ==
  \/ \E v \in 0..MaxN : WriteTracked(v)
  \/ \E v \in 0..MaxN : WriteIgnored(v)
  \/ Flush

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

IgnoredDoesNotSubscribe ==
  ignoredOnly /\ cleanAtIgnored => ~dirty

CleanSeesLatest ==
  ~dirty /\ read => lastT = tracked

FlushSeesIgnored ==
  ~dirty /\ read /\ ~ignoredOnly => lastI = ignored

UnreadZero ==
  ~read => runs = 0
====
