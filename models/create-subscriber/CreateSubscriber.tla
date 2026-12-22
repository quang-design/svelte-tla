---- MODULE CreateSubscriber ----
EXTENDS Integers

\* svelte: src/reactivity/create-subscriber.js:54 createSubscriber
\* svelte: src/reactivity/create-subscriber.js:65 effect_tracking
\* svelte: src/reactivity/create-subscriber.js:70 untrack(() => start(...))
\* svelte: src/reactivity/create-subscriber.js:76 queue_micro_task
\* svelte: src/reactivity/create-subscriber.js:82 subscribers === 0
\* svelte: src/internal/client/dom/task.js:16 queue_micro_task
\* svelte: src/internal/client/dom/task.js:38 flush_tasks
\* svelte: src/internal/client/reactivity/batch.js:1608 flush_tasks

CONSTANTS MaxReaders, MaxRuns

VARIABLES readers, starts, stops, pendingStop, value, runs, dirty, started, untracked, reentered

vars == <<readers, starts, stops, pendingStop, value, runs, dirty, started, untracked, reentered>>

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
  /\ reentered = FALSE

UntrackedRead ==
  /\ untracked' = TRUE
  /\ UNCHANGED <<readers, starts, stops, pendingStop, value, runs, dirty, started, reentered>>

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
  /\ UNCHANGED <<stops, value, untracked, reentered>>

DropReader ==
  /\ readers > 0
  /\ readers' = readers - 1
  /\ pendingStop' = (readers = 1)
  /\ dirty' = IF readers = 1 THEN FALSE ELSE dirty
  /\ UNCHANGED <<starts, stops, value, runs, started, untracked, reentered>>

Microtask ==
  /\ pendingStop
  /\ readers = 0
  /\ pendingStop' = FALSE
  /\ stops' = stops + 1
  /\ started' = FALSE
  /\ dirty' = FALSE
  /\ UNCHANGED <<readers, starts, value, runs, untracked, reentered>>

Flush ==
  /\ \/ /\ pendingStop
        /\ readers = 0
        /\ pendingStop' = FALSE
        /\ stops' = stops + 1
        /\ started' = FALSE
        /\ dirty' = FALSE
        /\ runs' = runs
        /\ UNCHANGED <<readers, starts, value, untracked, reentered>>
     \/ /\ dirty
        /\ runs < MaxRuns
        /\ dirty' = FALSE
        /\ runs' = runs + 1
        /\ UNCHANGED <<readers, starts, stops, pendingStop, value, started, untracked, reentered>>

Update ==
  /\ started
  /\ ~pendingStop
  /\ readers > 0
  /\ value < MaxRuns
  /\ value' = value + 1
  /\ dirty' = TRUE
  /\ UNCHANGED <<readers, starts, stops, pendingStop, runs, started, untracked, reentered>>

ReenterSubscribe ==
  /\ started
  /\ reentered' = TRUE
  /\ UNCHANGED <<readers, starts, stops, pendingStop, value, runs, dirty, started, untracked>>

Next ==
  \/ UntrackedRead
  \/ AddReader
  \/ DropReader
  \/ Microtask
  \/ Flush
  \/ Update
  \/ ReenterSubscribe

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
  /\ reentered \in BOOLEAN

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

ReenterNoRestart ==
  reentered => starts >= 1
====
