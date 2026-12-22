---- MODULE KitForms ----
EXTENDS Integers

\* kit: src/runtime/app/forms.js:80 enhance
\* kit: src/runtime/app/forms.js:99 success reset then invalidateAll
\* kit: src/runtime/app/forms.js:116 applyAction after invalidate
\* kit: src/runtime/client/client.js:2595 applyAction
\* kit: src/runtime/client/client.js:2602 redirect applyAction calls _goto invalidateAll
\* kit: src/runtime/client/client.js:2605 success/failure sets page.form

CONSTANTS MaxRuns

VARIABLES phase, result, didReset, invalidated, applied, redirected, errored, runs

vars == <<phase, result, didReset, invalidated, applied, redirected, errored, runs>>

Init ==
  /\ phase = 0
  /\ result = 0
  /\ didReset = FALSE
  /\ invalidated = FALSE
  /\ applied = FALSE
  /\ redirected = FALSE
  /\ errored = FALSE
  /\ runs = 0

Submit(r) ==
  /\ phase = 0
  /\ runs < MaxRuns
  /\ r \in 1..4
  /\ result' = r
  /\ phase' = 1
  /\ didReset' = FALSE
  /\ invalidated' = FALSE
  /\ applied' = FALSE
  /\ redirected' = FALSE
  /\ errored' = FALSE
  /\ runs' = runs + 1

Enhance ==
  /\ phase = 1
  /\ phase' = 2
  /\ applied' = TRUE
  /\ IF result = 1
       THEN /\ didReset' = TRUE
            /\ invalidated' = TRUE
            /\ UNCHANGED <<redirected, errored>>
       ELSE IF result = 2
       THEN UNCHANGED <<didReset, invalidated, redirected, errored>>
       ELSE IF result = 3
       THEN /\ redirected' = TRUE
            /\ invalidated' = TRUE
            /\ UNCHANGED <<didReset, errored>>
       ELSE /\ errored' = TRUE
            /\ UNCHANGED <<didReset, invalidated, redirected>>
  /\ UNCHANGED <<result, runs>>

Idle ==
  /\ phase = 2
  /\ phase' = 0
  /\ UNCHANGED <<result, didReset, invalidated, applied, redirected, errored, runs>>

Next ==
  \/ \E r \in 1..4 : Submit(r)
  \/ Enhance
  \/ Idle

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ phase \in 0..2
  /\ result \in 0..4
  /\ didReset \in BOOLEAN
  /\ invalidated \in BOOLEAN
  /\ applied \in BOOLEAN
  /\ redirected \in BOOLEAN
  /\ errored \in BOOLEAN
  /\ runs \in 0..MaxRuns

SuccessOrder ==
  applied /\ result = 1 => didReset /\ invalidated

FailureNoInvalidate ==
  applied /\ result = 2 => ~invalidated /\ ~didReset

RedirectInvalidates ==
  applied /\ result = 3 => redirected /\ invalidated

ErrorPage ==
  applied /\ result = 4 => errored

ApplyOnDone ==
  phase = 2 => applied

SubmittedPending ==
  phase = 1 => ~applied
====
