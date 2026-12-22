---- MODULE KitNavigate ----
EXTENDS Integers

\* kit: src/runtime/client/client.js:2330 goto
\* kit: src/runtime/client/client.js:2276 beforeNavigate
\* kit: src/runtime/client/client.js:2259 afterNavigate
\* kit: src/runtime/client/client.js:1677 cancel
\* kit: src/runtime/client/client.js:1687 before_navigate_callbacks.forEach is sync
\* kit: src/runtime/client/client.js:2044 after_navigate_callbacks
\* kit: src/runtime/app/state.svelte.js:44 navigating
\* kit: src/runtime/app/state/index.js:50 page

CONSTANTS MaxN, MaxRuns

VARIABLES url, dest, prev, pending, cancelled, navigating, beforeN, afterN, asyncLate, gotos

vars == <<url, dest, prev, pending, cancelled, navigating, beforeN, afterN, asyncLate, gotos>>

Init ==
  /\ url = 0
  /\ dest = 0
  /\ prev = 0
  /\ pending = FALSE
  /\ cancelled = FALSE
  /\ navigating = FALSE
  /\ beforeN = 0
  /\ afterN = 0
  /\ asyncLate = FALSE
  /\ gotos = 0

Goto(d) ==
  /\ ~pending
  /\ gotos < MaxRuns
  /\ d \in 0..MaxN
  /\ d /= url
  /\ dest' = d
  /\ prev' = url
  /\ pending' = TRUE
  /\ navigating' = TRUE
  /\ cancelled' = FALSE
  /\ asyncLate' = FALSE
  /\ beforeN' = beforeN + 1
  /\ gotos' = gotos + 1
  /\ UNCHANGED <<url, afterN>>

Cancel ==
  /\ pending
  /\ ~asyncLate
  /\ cancelled' = TRUE
  /\ pending' = FALSE
  /\ navigating' = FALSE
  /\ UNCHANGED <<url, dest, prev, beforeN, afterN, asyncLate, gotos>>

AsyncCancel ==
  /\ pending
  /\ asyncLate' = TRUE
  /\ UNCHANGED <<url, dest, prev, pending, cancelled, navigating, beforeN, afterN, gotos>>

Complete ==
  /\ pending
  /\ ~cancelled
  /\ url' = dest
  /\ pending' = FALSE
  /\ navigating' = FALSE
  /\ afterN' = afterN + 1
  /\ UNCHANGED <<dest, prev, cancelled, beforeN, asyncLate, gotos>>

Next ==
  \/ \E d \in 0..MaxN : Goto(d)
  \/ Cancel
  \/ AsyncCancel
  \/ Complete

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ url \in 0..MaxN
  /\ dest \in 0..MaxN
  /\ prev \in 0..MaxN
  /\ pending \in BOOLEAN
  /\ cancelled \in BOOLEAN
  /\ navigating \in BOOLEAN
  /\ beforeN \in 0..MaxRuns
  /\ afterN \in 0..MaxRuns
  /\ asyncLate \in BOOLEAN
  /\ gotos \in 0..MaxRuns

CancelKeepsUrl ==
  cancelled => url = prev

AfterOnSuccess ==
  afterN <= gotos

NavigatingIffPending ==
  navigating <=> pending

BeforeOnGoto ==
  beforeN = gotos

AsyncLateNotCancelled ==
  asyncLate /\ pending => ~cancelled

CompleteMovesUrl ==
  afterN > 0 /\ ~pending /\ ~cancelled => url = dest
====
