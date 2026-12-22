---- MODULE Attach ----
EXTENDS Integers

\* svelte: src/attachments/index.js:30 createAttachmentKey
\* svelte: src/internal/client/dom/elements/attachments.js:12 attach
\* svelte: src/internal/client/dom/elements/attachments.js:19 managed
\* svelte: src/internal/client/dom/elements/attachments.js:28 effect(() => fn(node))
\* svelte: src/internal/client/index.js:32 attach export

CONSTANTS MaxN, MaxRuns

VARIABLES mounted, n, dirty, runs, cleans, lastN

Never == -1

vars == <<mounted, n, dirty, runs, cleans, lastN>>

Init ==
  /\ mounted = FALSE
  /\ n = 0
  /\ dirty = FALSE
  /\ runs = 0
  /\ cleans = 0
  /\ lastN = Never

Mount ==
  /\ ~mounted
  /\ runs < MaxRuns
  /\ mounted' = TRUE
  /\ dirty' = FALSE
  /\ runs' = runs + 1
  /\ lastN' = n
  /\ UNCHANGED <<n, cleans>>

Write(v) ==
  /\ mounted
  /\ v \in 0..MaxN
  /\ v /= n
  /\ n' = v
  /\ dirty' = TRUE
  /\ UNCHANGED <<mounted, runs, cleans, lastN>>

Flush ==
  /\ mounted
  /\ dirty
  /\ runs < MaxRuns
  /\ dirty' = FALSE
  /\ runs' = runs + 1
  /\ cleans' = cleans + 1
  /\ lastN' = n
  /\ UNCHANGED <<mounted, n>>

Unmount ==
  /\ mounted
  /\ mounted' = FALSE
  /\ dirty' = FALSE
  /\ cleans' = cleans + 1
  /\ UNCHANGED <<n, runs, lastN>>

Next ==
  \/ Mount
  \/ \E v \in 0..MaxN : Write(v)
  \/ Flush
  \/ Unmount

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mounted \in BOOLEAN
  /\ n \in 0..MaxN
  /\ dirty \in BOOLEAN
  /\ runs \in 0..MaxRuns
  /\ cleans \in 0..MaxRuns
  /\ lastN \in (0..MaxN) \cup {Never}

CleanSeesN ==
  mounted /\ ~dirty /\ runs > 0 => lastN = n

LiveCleans ==
  mounted => cleans = runs - 1

DestroyCleans ==
  ~mounted /\ runs > 0 => cleans = runs

MountRunsOnce ==
  mounted /\ ~dirty => runs >= 1
====
