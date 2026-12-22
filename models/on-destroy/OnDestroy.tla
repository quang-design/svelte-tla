---- MODULE OnDestroy ----
EXTENDS Integers

\* svelte: src/index-client.js:115 onDestroy
\* svelte: src/index-client.js:120 onMount(() => () => untrack(fn))
\* svelte: src/index-client.js:91 onMount
\* svelte: src/index-server.js:8 server onDestroy registers renderer.on_destroy
\* svelte: src/index-server.js:16 onMount is a server noop

CONSTANTS MaxRuns

VARIABLES mounted, mountRuns, destroyRuns, mountCleans

vars == <<mounted, mountRuns, destroyRuns, mountCleans>>

Init ==
  /\ mounted = FALSE
  /\ mountRuns = 0
  /\ destroyRuns = 0
  /\ mountCleans = 0

Mount ==
  /\ ~mounted
  /\ mountRuns < MaxRuns
  /\ mounted' = TRUE
  /\ mountRuns' = mountRuns + 1
  /\ UNCHANGED <<destroyRuns, mountCleans>>

Unmount ==
  /\ mounted
  /\ mounted' = FALSE
  /\ destroyRuns' = destroyRuns + 1
  /\ mountCleans' = mountCleans + 1
  /\ UNCHANGED mountRuns

Next ==
  \/ Mount
  \/ Unmount

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mounted \in BOOLEAN
  /\ mountRuns \in 0..MaxRuns
  /\ destroyRuns \in 0..MaxRuns
  /\ mountCleans \in 0..MaxRuns

DestroyBalance ==
  IF mounted
    THEN destroyRuns = mountRuns - 1
    ELSE destroyRuns = mountRuns

MountBeforeDestroy ==
  destroyRuns <= mountRuns

CleanupPairs ==
  mountCleans = destroyRuns

NoDestroyWhileIdle ==
  ~mounted => destroyRuns = mountRuns
====
