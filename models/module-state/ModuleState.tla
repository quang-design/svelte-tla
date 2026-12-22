---- MODULE ModuleState ----
EXTENDS Integers

\* svelte: src/compiler/index.js:104 compileModule
\* svelte: src/compiler/phases/3-transform/client/visitors/VariableDeclaration.js:129 module $state
\* svelte: src/compiler/phases/3-transform/client/visitors/CallExpression.js:24 class and module $state
\* svelte: src/internal/client/reactivity/sources.js:98 state

CONSTANTS MaxN, MaxRuns

VARIABLES moduleN, classN, seenM, seenC, pendingM, pendingC, writes, flushes, started

Never == -1

vars == <<moduleN, classN, seenM, seenC, pendingM, pendingC, writes, flushes, started>>

Init ==
  /\ moduleN = 0
  /\ classN = 0
  /\ seenM = Never
  /\ seenC = Never
  /\ pendingM = TRUE
  /\ pendingC = TRUE
  /\ writes = 0
  /\ flushes = 0
  /\ started = FALSE

WriteModule(v) ==
  /\ v \in 0..MaxN
  /\ v /= moduleN
  /\ writes < MaxRuns
  /\ moduleN' = v
  /\ pendingM' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<classN, seenM, seenC, pendingC, flushes, started>>

WriteClass(v) ==
  /\ v \in 0..MaxN
  /\ v /= classN
  /\ writes < MaxRuns
  /\ classN' = v
  /\ pendingC' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<moduleN, seenM, seenC, pendingM, flushes, started>>

Flush ==
  /\ flushes < MaxRuns
  /\ flushes' = flushes + 1
  /\ started' = TRUE
  /\ IF pendingM
       THEN /\ seenM' = moduleN
            /\ pendingM' = FALSE
       ELSE UNCHANGED <<seenM, pendingM>>
  /\ IF pendingC
       THEN /\ seenC' = classN
            /\ pendingC' = FALSE
       ELSE UNCHANGED <<seenC, pendingC>>
  /\ UNCHANGED <<moduleN, classN, writes>>

Next ==
  \/ \E v \in 0..MaxN : WriteModule(v)
  \/ \E v \in 0..MaxN : WriteClass(v)
  \/ Flush

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ moduleN \in 0..MaxN
  /\ classN \in 0..MaxN
  /\ seenM \in (0..MaxN) \cup {Never}
  /\ seenC \in (0..MaxN) \cup {Never}
  /\ pendingM \in BOOLEAN
  /\ pendingC \in BOOLEAN
  /\ writes \in 0..MaxRuns
  /\ flushes \in 0..MaxRuns
  /\ started \in BOOLEAN

ModuleCleanSees ==
  started /\ ~pendingM => seenM = moduleN

ClassCleanSees ==
  started /\ ~pendingC => seenC = classN

SharedModule ==
  started /\ ~pendingM => seenM = moduleN
====
