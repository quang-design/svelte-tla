---- MODULE OnMount ----
EXTENDS Integers

CONSTANTS MaxRuns

VARIABLES mounted, runs, cleans

vars == <<mounted, runs, cleans>>

Init ==
  /\ mounted = FALSE
  /\ runs = 0
  /\ cleans = 0

Mount ==
  /\ ~mounted
  /\ runs < MaxRuns
  /\ mounted' = TRUE
  /\ runs' = runs + 1
  /\ UNCHANGED cleans

Unmount ==
  /\ mounted
  /\ mounted' = FALSE
  /\ cleans' = cleans + 1
  /\ UNCHANGED runs

Next ==
  \/ Mount
  \/ Unmount

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mounted \in BOOLEAN
  /\ runs \in 0..MaxRuns
  /\ cleans \in 0..MaxRuns

MountRunsOnce ==
  mounted => runs = cleans + 1

CleanOnUnmount ==
  ~mounted => runs = cleans

CleanupOnce ==
  cleans <= runs
====
