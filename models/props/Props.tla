---- MODULE Props ----
EXTENDS Integers

\* svelte: src/compiler/phases/2-analyze/visitors/VariableDeclarator.js:126 $bindable
\* svelte: src/compiler/phases/3-transform/client/visitors/Program.js:110 bindable mutate
\* svelte: src/internal/client/reactivity/props.js:275 prop
\* svelte: src/internal/client/reactivity/props.js:277 PROPS_IS_BINDABLE
\* svelte: src/internal/client/reactivity/props.js:393 local override derived

CONSTANTS MaxN

VARIABLES parent, child, bindable, overridden

vars == <<parent, child, bindable, overridden>>

Init ==
  /\ parent = 0
  /\ child = 0
  /\ bindable \in BOOLEAN
  /\ overridden = FALSE

ParentWrite(v) ==
  /\ v \in 0..MaxN
  /\ v /= parent
  /\ parent' = v
  /\ child' = v
  /\ overridden' = FALSE
  /\ UNCHANGED bindable

ChildWrite(v) ==
  /\ v \in 0..MaxN
  /\ v /= child
  /\ child' = v
  /\ IF bindable
       THEN /\ parent' = v
            /\ overridden' = FALSE
       ELSE /\ overridden' = (v /= parent)
            /\ UNCHANGED parent
  /\ UNCHANGED bindable

Next ==
  \/ \E v \in 0..MaxN : ParentWrite(v)
  \/ \E v \in 0..MaxN : ChildWrite(v)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ parent \in 0..MaxN
  /\ child \in 0..MaxN
  /\ bindable \in BOOLEAN
  /\ overridden \in BOOLEAN

BindSync ==
  bindable => parent = child

FlowDown ==
  ~overridden => child = parent

LocalHold ==
  overridden => ~bindable /\ child /= parent
====
