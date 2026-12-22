---- MODULE StateRaw ----
EXTENDS Integers

\* svelte: src/compiler/phases/3-transform/client/visitors/CallExpression.js:24 $state.raw
\* svelte: src/compiler/phases/3-transform/client/visitors/CallExpression.js:33 proxy only for $state
\* svelte: src/internal/client/proxy.js:41 proxy
\* svelte: src/internal/shared/clone.js:21 snapshot
\* svelte: src/compiler/phases/3-transform/client/visitors/CallExpression.js:58 $state.snapshot

CONSTANTS MaxN, MaxRuns

VARIABLES rawN, deepN, rawSeen, deepSeen, rawPending, deepPending, rawMutated, rawGen, rawSeenGen, snapN, snapTaken, snapFresh, writes, flushes, started

Never == -1

vars == <<rawN, deepN, rawSeen, deepSeen, rawPending, deepPending, rawMutated, rawGen, rawSeenGen, snapN, snapTaken, snapFresh, writes, flushes, started>>

Init ==
  /\ rawN = 0
  /\ deepN = 0
  /\ rawSeen = Never
  /\ deepSeen = Never
  /\ rawPending = TRUE
  /\ deepPending = TRUE
  /\ rawMutated = FALSE
  /\ rawGen = 0
  /\ rawSeenGen = Never
  /\ snapN = Never
  /\ snapTaken = FALSE
  /\ snapFresh = FALSE
  /\ writes = 0
  /\ flushes = 0
  /\ started = FALSE

MutateRaw(v) ==
  /\ v \in 0..MaxN
  /\ v /= rawN
  /\ writes < MaxRuns
  /\ rawN' = v
  /\ rawMutated' = TRUE
  /\ rawGen' = rawGen + 1
  /\ writes' = writes + 1
  /\ UNCHANGED <<deepN, rawSeen, deepSeen, rawPending, deepPending, rawSeenGen, snapN, snapTaken, snapFresh, flushes, started>>

ReplaceRaw(v) ==
  /\ v \in 0..MaxN
  /\ v /= rawN
  /\ writes < MaxRuns
  /\ rawN' = v
  /\ rawPending' = TRUE
  /\ rawMutated' = FALSE
  /\ rawGen' = rawGen + 1
  /\ writes' = writes + 1
  /\ UNCHANGED <<deepN, rawSeen, deepSeen, deepPending, rawSeenGen, snapN, snapTaken, snapFresh, flushes, started>>

MutateDeep(v) ==
  /\ v \in 0..MaxN
  /\ v /= deepN
  /\ writes < MaxRuns
  /\ deepN' = v
  /\ deepPending' = TRUE
  /\ writes' = writes + 1
  /\ snapFresh' = FALSE
  /\ UNCHANGED <<rawN, rawSeen, deepSeen, rawPending, rawMutated, rawGen, rawSeenGen, snapN, snapTaken, flushes, started>>

Snapshot ==
  /\ snapN' = deepN
  /\ snapTaken' = TRUE
  /\ snapFresh' = TRUE
  /\ UNCHANGED <<rawN, deepN, rawSeen, deepSeen, rawPending, deepPending, rawMutated, rawGen, rawSeenGen, writes, flushes, started>>

MutateSnap(v) ==
  /\ snapTaken
  /\ v \in 0..MaxN
  /\ v /= snapN
  /\ snapN' = v
  /\ snapFresh' = FALSE
  /\ UNCHANGED <<rawN, deepN, rawSeen, deepSeen, rawPending, deepPending, rawMutated, rawGen, rawSeenGen, snapTaken, writes, flushes, started>>

Flush ==
  /\ flushes < MaxRuns
  /\ flushes' = flushes + 1
  /\ started' = TRUE
  /\ IF rawPending
       THEN /\ rawSeen' = rawN
            /\ rawPending' = FALSE
            /\ rawMutated' = FALSE
            /\ rawSeenGen' = rawGen
       ELSE UNCHANGED <<rawSeen, rawPending, rawMutated, rawSeenGen>>
  /\ IF deepPending
       THEN /\ deepSeen' = deepN
            /\ deepPending' = FALSE
       ELSE UNCHANGED <<deepSeen, deepPending>>
  /\ UNCHANGED <<rawN, deepN, rawGen, snapN, snapTaken, snapFresh, writes>>

Next ==
  \/ \E v \in 0..MaxN : MutateRaw(v)
  \/ \E v \in 0..MaxN : ReplaceRaw(v)
  \/ \E v \in 0..MaxN : MutateDeep(v)
  \/ Snapshot
  \/ \E v \in 0..MaxN : MutateSnap(v)
  \/ Flush

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ rawN \in 0..MaxN
  /\ deepN \in 0..MaxN
  /\ rawSeen \in (0..MaxN) \cup {Never}
  /\ deepSeen \in (0..MaxN) \cup {Never}
  /\ rawPending \in BOOLEAN
  /\ deepPending \in BOOLEAN
  /\ rawMutated \in BOOLEAN
  /\ rawGen \in 0..MaxRuns
  /\ rawSeenGen \in (0..MaxRuns) \cup {Never}
  /\ snapN \in (0..MaxN) \cup {Never}
  /\ snapTaken \in BOOLEAN
  /\ snapFresh \in BOOLEAN
  /\ writes \in 0..MaxRuns
  /\ flushes \in 0..MaxRuns
  /\ started \in BOOLEAN

DeepCleanSees ==
  started /\ ~deepPending => deepSeen = deepN

RawReplaceSees ==
  started /\ ~rawPending /\ ~rawMutated => rawSeen = rawN

RawMutateSilent ==
  rawMutated /\ started => rawSeenGen /= rawGen

SnapFreshCopy ==
  snapFresh => snapTaken /\ snapN = deepN
====
