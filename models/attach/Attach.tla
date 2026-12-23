---- MODULE Attach ----
EXTENDS Integers

\* svelte: src/attachments/index.js:30 createAttachmentKey
\* svelte: src/internal/client/dom/elements/attachments.js:12 attach
\* svelte: src/internal/client/dom/elements/attachments.js:19 managed
\* svelte: src/internal/client/dom/elements/attachments.js:28 effect(() => fn(node))
\* svelte: src/internal/client/index.js:32 attach export
\* Docs: https://svelte.dev/docs/svelte/@attach
\* Attachment body runs inside an effect; returned cleanup runs before re-run and on unmount.
\* Async work started in the attachment must not continue after cleanup (same contract as $effect).

CONSTANTS MaxN, MaxRuns

VARIABLES mounted, n, dirty, runs, cleans, lastN, inflight, cancelled, late

Never == -1

vars == <<mounted, n, dirty, runs, cleans, lastN, inflight, cancelled, late>>

Init ==
  /\ mounted = FALSE
  /\ n = 0
  /\ dirty = FALSE
  /\ runs = 0
  /\ cleans = 0
  /\ lastN = Never
  /\ inflight = FALSE
  /\ cancelled = FALSE
  /\ late = 0

Mount ==
  /\ ~mounted
  /\ runs < MaxRuns
  /\ mounted' = TRUE
  /\ dirty' = FALSE
  /\ runs' = runs + 1
  /\ lastN' = n
  /\ inflight' = FALSE
  /\ cancelled' = FALSE
  /\ UNCHANGED <<n, cleans, late>>

Write(v) ==
  /\ mounted
  /\ v \in 0..MaxN
  /\ v /= n
  /\ n' = v
  /\ dirty' = TRUE
  /\ UNCHANGED <<mounted, runs, cleans, lastN, inflight, cancelled, late>>

StartAsync ==
  /\ mounted
  /\ ~inflight
  /\ inflight' = TRUE
  /\ cancelled' = FALSE
  /\ UNCHANGED <<mounted, n, dirty, runs, cleans, lastN, late>>

Flush ==
  /\ mounted
  /\ dirty
  /\ runs < MaxRuns
  /\ dirty' = FALSE
  /\ runs' = runs + 1
  /\ cleans' = cleans + 1
  /\ lastN' = n
  /\ cancelled' = IF inflight THEN TRUE ELSE cancelled
  /\ UNCHANGED <<mounted, n, inflight, late>>

Unmount ==
  /\ mounted
  /\ mounted' = FALSE
  /\ dirty' = FALSE
  /\ cleans' = cleans + 1
  /\ cancelled' = IF inflight THEN TRUE ELSE cancelled
  /\ UNCHANGED <<n, runs, lastN, inflight, late>>

ResolveAsync ==
  /\ inflight
  /\ inflight' = FALSE
  /\ late' = IF (~mounted /\ ~cancelled) THEN late + 1 ELSE late
  /\ UNCHANGED <<mounted, n, dirty, runs, cleans, lastN, cancelled>>

Next ==
  \/ Mount
  \/ \E v \in 0..MaxN : Write(v)
  \/ StartAsync
  \/ Flush
  \/ Unmount
  \/ ResolveAsync

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mounted \in BOOLEAN
  /\ n \in 0..MaxN
  /\ dirty \in BOOLEAN
  /\ runs \in 0..MaxRuns
  /\ cleans \in 0..MaxRuns
  /\ lastN \in (0..MaxN) \cup {Never}
  /\ inflight \in BOOLEAN
  /\ cancelled \in BOOLEAN
  /\ late \in 0..MaxRuns

CleanSeesN ==
  mounted /\ ~dirty /\ runs > 0 => lastN = n

LiveCleans ==
  mounted => cleans = runs - 1

DestroyCleans ==
  ~mounted /\ runs > 0 => cleans = runs

NoLateAfterDestroy ==
  ~mounted => late = 0

UnmountCancelsInflight ==
  ~mounted /\ inflight => cancelled
====
