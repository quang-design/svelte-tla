---- MODULE CreateSubscriber ----
EXTENDS Integers

CONSTANTS MaxReaders, MaxRuns

VARIABLES readers, starts, stops, pendingStop, value, runs, dirty, started, untracked

vars == <<readers, starts, stops, pendingStop, value, runs, dirty, started, untracked>>

Init ==
  /\ readers = 0
  /\ starts = 0
  /\ stops = 0
  /\ pendingStop = FALSE
  /\ value = 0
  /\ runs = 0
  /\ dirty = FALSE
  /\ started = FALSE
  /\ untracked = FALSE

UntrackedRead ==
  /\ untracked' = TRUE
  /\ UNCHANGED <<readers, starts, stops, pendingStop, value, runs, dirty, started>>

AddReader ==
  /\ readers < MaxReaders
  /\ runs < MaxRuns
  /\ ~pendingStop
  /\ readers' = readers + 1
  /\ started' = TRUE
  /\ starts' = IF started THEN starts ELSE starts + 1
  /\ runs' = runs + 1
  /\ dirty' = FALSE
  /\ pendingStop' = FALSE
  /\ UNCHANGED <<stops, value, untracked>>

DropReader ==
  /\ readers > 0
  /\ readers' = readers - 1
  /\ pendingStop' = (readers = 1)
  /\ dirty' = IF readers = 1 THEN FALSE ELSE dirty
  /\ UNCHANGED <<starts, stops, value, runs, started, untracked>>

Microtask ==
  /\ pendingStop
  /\ readers = 0
  /\ pendingStop' = FALSE
  /\ stops' = stops + 1
  /\ started' = FALSE
  /\ dirty' = FALSE
  /\ UNCHANGED <<readers, starts, value, runs, untracked>>

Update ==
  /\ started
  /\ ~pendingStop
  /\ value < MaxRuns
  /\ value' = value + 1
  /\ dirty' = TRUE
  /\ UNCHANGED <<readers, starts, stops, pendingStop, runs, started, untracked>>

Flush ==
  /\ dirty
  /\ runs < MaxRuns
  /\ dirty' = FALSE
  /\ runs' = runs + 1
  /\ UNCHANGED <<readers, starts, stops, pendingStop, value, started, untracked>>

Next ==
  \/ UntrackedRead
  \/ AddReader
  \/ DropReader
  \/ Microtask
  \/ Update
  \/ Flush

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ readers \in 0..MaxReaders
  /\ starts \in 0..MaxRuns
  /\ stops \in 0..MaxRuns
  /\ pendingStop \in BOOLEAN
  /\ value \in 0..MaxRuns
  /\ runs \in 0..MaxRuns
  /\ dirty \in BOOLEAN
  /\ started \in BOOLEAN
  /\ untracked \in BOOLEAN

StartOnTrack ==
  readers > 0 => started

NoStartUntilTrack ==
  starts = 0 => ~started

SharedStart ==
  starts <= stops + 1

StopAfterLast ==
  ~started /\ ~pendingStop => readers = 0

PendingStopIdle ==
  pendingStop => readers = 0

UpdateDirties ==
  dirty => started
====
