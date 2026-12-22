---- MODULE KitSsrIsolation ----
EXTENDS Integers

\* kit: docs https://svelte.dev/docs/kit/state-management Avoid shared state on the server
\* kit: src/runtime/client/state.svelte.js:33 page is request-local on the client module
\* svelte module-level $state survives across concurrent SSR requests

CONSTANTS MaxN

VARIABLES liveA, liveB, isoA, isoB, shared, seenA, seenB, readA, readB, sharedUsed, leaked, wroteA

Never == -1

vars == <<liveA, liveB, isoA, isoB, shared, seenA, seenB, readA, readB, sharedUsed, leaked, wroteA>>

Init ==
  /\ liveA = FALSE
  /\ liveB = FALSE
  /\ isoA = Never
  /\ isoB = Never
  /\ shared = 0
  /\ seenA = Never
  /\ seenB = Never
  /\ readA = FALSE
  /\ readB = FALSE
  /\ sharedUsed = FALSE
  /\ leaked = FALSE
  /\ wroteA = FALSE

StartA ==
  /\ ~liveA
  /\ liveA' = TRUE
  /\ isoA' = 0
  /\ readA' = FALSE
  /\ seenA' = Never
  /\ UNCHANGED <<liveB, isoB, shared, seenB, readB, sharedUsed, leaked, wroteA>>

StartB ==
  /\ ~liveB
  /\ liveB' = TRUE
  /\ isoB' = 0
  /\ readB' = FALSE
  /\ seenB' = Never
  /\ UNCHANGED <<liveA, isoA, shared, seenA, readA, sharedUsed, leaked, wroteA>>

WriteIsoA(v) ==
  /\ liveA
  /\ v \in 0..MaxN
  /\ isoA' = v
  /\ wroteA' = TRUE
  /\ readA' = FALSE
  /\ UNCHANGED <<liveA, liveB, isoB, shared, seenA, seenB, readB, sharedUsed, leaked>>

WriteIsoB(v) ==
  /\ liveB
  /\ v \in 0..MaxN
  /\ isoB' = v
  /\ readB' = FALSE
  /\ UNCHANGED <<liveA, liveB, isoA, shared, seenA, seenB, readA, sharedUsed, leaked, wroteA>>

WriteSharedA(v) ==
  /\ liveA
  /\ v \in 0..MaxN
  /\ shared' = v
  /\ sharedUsed' = TRUE
  /\ wroteA' = TRUE
  /\ UNCHANGED <<liveA, liveB, isoA, isoB, seenA, seenB, readA, readB, leaked>>

WriteSharedB(v) ==
  /\ liveB
  /\ v \in 0..MaxN
  /\ shared' = v
  /\ sharedUsed' = TRUE
  /\ UNCHANGED <<liveA, liveB, isoA, isoB, seenA, seenB, readA, readB, leaked, wroteA>>

ReadIsoA ==
  /\ liveA
  /\ seenA' = isoA
  /\ readA' = TRUE
  /\ UNCHANGED <<liveA, liveB, isoA, isoB, shared, seenB, readB, sharedUsed, leaked, wroteA>>

ReadIsoB ==
  /\ liveB
  /\ seenB' = isoB
  /\ readB' = TRUE
  /\ UNCHANGED <<liveA, liveB, isoA, isoB, shared, seenA, readA, sharedUsed, leaked, wroteA>>

ReadSharedA ==
  /\ liveA
  /\ seenA' = shared
  /\ readA' = TRUE
  /\ sharedUsed' = TRUE
  /\ leaked' = (leaked \/ (wroteA /\ liveB /\ shared /= isoA))
  /\ UNCHANGED <<liveA, liveB, isoA, isoB, shared, seenB, readB, wroteA>>

ReadSharedB ==
  /\ liveB
  /\ seenB' = shared
  /\ readB' = TRUE
  /\ sharedUsed' = TRUE
  /\ leaked' = (leaked \/ (wroteA /\ liveA /\ shared /= isoB))
  /\ UNCHANGED <<liveA, liveB, isoA, isoB, shared, seenA, readA, wroteA>>

EndA ==
  /\ liveA
  /\ liveA' = FALSE
  /\ UNCHANGED <<liveB, isoA, isoB, shared, seenA, seenB, readA, readB, sharedUsed, leaked, wroteA>>

EndB ==
  /\ liveB
  /\ liveB' = FALSE
  /\ UNCHANGED <<liveA, isoA, isoB, shared, seenA, seenB, readA, readB, sharedUsed, leaked, wroteA>>

Next ==
  \/ StartA
  \/ StartB
  \/ \E v \in 0..MaxN : WriteIsoA(v)
  \/ \E v \in 0..MaxN : WriteIsoB(v)
  \/ \E v \in 0..MaxN : WriteSharedA(v)
  \/ \E v \in 0..MaxN : WriteSharedB(v)
  \/ ReadIsoA
  \/ ReadIsoB
  \/ ReadSharedA
  \/ ReadSharedB
  \/ EndA
  \/ EndB

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ liveA \in BOOLEAN
  /\ liveB \in BOOLEAN
  /\ isoA \in {Never} \cup (0..MaxN)
  /\ isoB \in {Never} \cup (0..MaxN)
  /\ shared \in 0..MaxN
  /\ seenA \in {Never} \cup (0..MaxN)
  /\ seenB \in {Never} \cup (0..MaxN)
  /\ readA \in BOOLEAN
  /\ readB \in BOOLEAN
  /\ sharedUsed \in BOOLEAN
  /\ leaked \in BOOLEAN
  /\ wroteA \in BOOLEAN

IsolatedA ==
  readA /\ ~sharedUsed => seenA = isoA

IsolatedB ==
  readB /\ ~sharedUsed => seenB = isoB

NoLeakWhenIsolated ==
  ~sharedUsed => ~leaked

LiveAHasSlot ==
  liveA => isoA /= Never

LiveBHasSlot ==
  liveB => isoB /= Never

LeakNeedsWriteA ==
  leaked => wroteA
====
