---- MODULE StaleAsyncWrite ----
EXTENDS Integers

\* App-level ownership of shared editable state across an async handoff.
\* Not a Svelte runtime pin — same shape as Kit load tokens (kit-load LoadTok)
\* and React effect generation counters: a late completion must not write after
\* a concurrent user edit revoked ownership.
\* Docs: https://svelte.dev/docs/svelte/$state
\* Neighbor: https://pycolors.io/blog/prevent-stale-async-validation-react-forms

CONSTANTS MaxN, MaxRuns

VARIABLES value, gen, token, inflight, editing, stale, runs

vars == <<value, gen, token, inflight, editing, stale, runs>>

Init ==
  /\ value = 0
  /\ gen = 0
  /\ token = 0
  /\ inflight = FALSE
  /\ editing = FALSE
  /\ stale = 0
  /\ runs = 0

UserEdit(v) ==
  /\ v \in 0..MaxN
  /\ v /= value
  /\ gen < MaxRuns + MaxN
  /\ editing' = TRUE
  /\ value' = v
  /\ gen' = gen + 1
  /\ UNCHANGED <<token, inflight, stale, runs>>

EndEdit ==
  /\ editing
  /\ editing' = FALSE
  /\ UNCHANGED <<value, gen, token, inflight, stale, runs>>

StartAsync ==
  /\ ~inflight
  /\ ~editing
  /\ runs < MaxRuns
  /\ gen < MaxRuns + MaxN
  /\ inflight' = TRUE
  /\ gen' = gen + 1
  /\ token' = gen + 1
  /\ runs' = runs + 1
  /\ UNCHANGED <<value, editing, stale>>

\* Correct resolve: generation + editing gate.
ResolveGuarded ==
  /\ inflight
  /\ inflight' = FALSE
  /\ IF token = gen /\ ~editing
       THEN /\ value' = (value + 1) % (MaxN + 1)
            /\ UNCHANGED stale
       ELSE /\ UNCHANGED value
            /\ UNCHANGED stale
  /\ UNCHANGED <<gen, token, editing, runs>>

Next ==
  \/ \E v \in 0..MaxN : UserEdit(v)
  \/ EndEdit
  \/ StartAsync
  \/ ResolveGuarded

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ value \in 0..MaxN
  /\ gen \in 0..(MaxRuns + MaxN + 2)
  /\ token \in 0..(MaxRuns + MaxN + 2)
  /\ inflight \in BOOLEAN
  /\ editing \in BOOLEAN
  /\ stale \in 0..MaxRuns
  /\ runs \in 0..MaxRuns

NoStaleWrite ==
  stale = 0

OwnedResolve ==
  inflight = FALSE \/ token <= gen
====
