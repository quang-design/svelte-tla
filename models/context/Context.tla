---- MODULE Context ----
EXTENDS Integers

\* svelte: src/internal/client/context.js:102 getContext
\* svelte: src/internal/client/context.js:122 setContext
\* svelte: src/internal/client/context.js:149 hasContext
\* svelte: src/internal/shared/context.js:47 get_or_init_context_map
\* svelte: src/internal/server/context.js:30 server getContext
\* svelte: src/internal/server/context.js:43 server setContext
\* svelte: src/internal/server/context.js:58 server hasContext

CONSTANTS MaxN

VARIABLES parentVal, override, mounted, has, got

Unset == -1
OverrideVal == 2

vars == <<parentVal, override, mounted, has, got>>

Init ==
  /\ parentVal = Unset
  /\ override = FALSE
  /\ mounted = FALSE
  /\ has = FALSE
  /\ got = Unset

SetParent(v) ==
  /\ ~mounted
  /\ v \in 0..MaxN
  /\ parentVal' = v
  /\ UNCHANGED <<override, mounted, has, got>>

ClearParent ==
  /\ ~mounted
  /\ parentVal /= Unset
  /\ parentVal' = Unset
  /\ UNCHANGED <<override, mounted, has, got>>

MountChild(o) ==
  /\ ~mounted
  /\ o \in BOOLEAN
  /\ mounted' = TRUE
  /\ override' = o
  /\ has' = (o \/ parentVal /= Unset)
  /\ got' = IF o THEN OverrideVal ELSE parentVal
  /\ UNCHANGED parentVal

UnmountChild ==
  /\ mounted
  /\ mounted' = FALSE
  /\ override' = FALSE
  /\ has' = FALSE
  /\ got' = Unset
  /\ UNCHANGED parentVal

Next ==
  \/ \E v \in 0..MaxN : SetParent(v)
  \/ ClearParent
  \/ \E o \in BOOLEAN : MountChild(o)
  \/ UnmountChild

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ parentVal \in (0..MaxN) \cup {Unset}
  /\ override \in BOOLEAN
  /\ mounted \in BOOLEAN
  /\ has \in BOOLEAN
  /\ got \in (0..MaxN) \cup {Unset, OverrideVal}

ChildSeesParent ==
  mounted /\ ~override /\ parentVal /= Unset => has /\ got = parentVal

OverrideWins ==
  mounted /\ override => has /\ got = OverrideVal

HasMatchesGet ==
  mounted => (has <=> got /= Unset)

MissingIsUnset ==
  mounted /\ ~override /\ parentVal = Unset => ~has /\ got = Unset
====
