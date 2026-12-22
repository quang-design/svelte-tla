---- MODULE OnMount ----
EXTENDS Integers

\* svelte: src/index-client.js:91 onMount
\* svelte: src/index-client.js:100 untrack(fn)
\* svelte: src/index-client.js:101 typeof cleanup === 'function'

CONSTANTS MaxRuns

VARIABLES mounted, runs, cleans, asyncFn, kept, asyncSkips

vars == <<mounted, runs, cleans, asyncFn, kept, asyncSkips>>

Init ==
  /\ mounted = FALSE
  /\ runs = 0
  /\ cleans = 0
  /\ asyncFn = FALSE
  /\ kept = FALSE
  /\ asyncSkips = 0

Mount ==
  /\ ~mounted
  /\ runs < MaxRuns
  /\ mounted' = TRUE
  /\ runs' = runs + 1
  /\ asyncFn' = FALSE
  /\ kept' = TRUE
  /\ UNCHANGED <<cleans, asyncSkips>>

MountAsync ==
  /\ ~mounted
  /\ runs < MaxRuns
  /\ mounted' = TRUE
  /\ runs' = runs + 1
  /\ asyncFn' = TRUE
  /\ kept' = FALSE
  /\ UNCHANGED <<cleans, asyncSkips>>

Unmount ==
  /\ mounted
  /\ mounted' = FALSE
  /\ kept' = FALSE
  /\ cleans' = IF kept THEN cleans + 1 ELSE cleans
  /\ asyncSkips' = IF kept THEN asyncSkips ELSE asyncSkips + 1
  /\ UNCHANGED <<runs, asyncFn>>

Next ==
  \/ Mount
  \/ MountAsync
  \/ Unmount

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mounted \in BOOLEAN
  /\ runs \in 0..MaxRuns
  /\ cleans \in 0..MaxRuns
  /\ asyncFn \in BOOLEAN
  /\ kept \in BOOLEAN
  /\ asyncSkips \in 0..MaxRuns

CleanupOnce ==
  cleans <= runs

KeptIffSyncMounted ==
  kept <=> (mounted /\ ~asyncFn)

CleanupBalance ==
  IF mounted
    THEN cleans + asyncSkips = runs - 1
    ELSE cleans + asyncSkips = runs

AsyncCleanupIgnored ==
  asyncFn => ~kept
====
