---- MODULE Ssr ----
EXTENDS Integers

\* svelte: src/internal/server/index.js:71 render
\* svelte: src/server/index.js:1 svelte/server export
\* svelte: src/compiler/phases/3-transform/server/visitors/ExpressionStatement.js:14 $effect stripped
\* svelte: src/index-server.js:8 onDestroy
\* svelte: src/index-server.js:16 onMount noop
\* svelte: src/internal/server/renderer.js:531 on_destroy
\* svelte: src/internal/server/renderer.js:700 #run_on_destroy
\* svelte: src/compiler/phases/3-transform/server/visitors/CallExpression.js:39 server $state is a plain value

CONSTANTS MaxN, MaxRuns

VARIABLES renders, moduleN, lastBody, effectRuns, mountRuns, destroyRuns, wrote

vars == <<renders, moduleN, lastBody, effectRuns, mountRuns, destroyRuns, wrote>>

Never == -1

Init ==
  /\ renders = 0
  /\ moduleN = 0
  /\ lastBody = Never
  /\ effectRuns = 0
  /\ mountRuns = 0
  /\ destroyRuns = 0
  /\ wrote = FALSE

Render ==
  /\ renders < MaxRuns
  /\ renders' = renders + 1
  /\ lastBody' = moduleN
  /\ destroyRuns' = destroyRuns + 1
  /\ wrote' = FALSE
  /\ UNCHANGED <<moduleN, effectRuns, mountRuns>>

WriteModule(v) ==
  /\ v \in 0..MaxN
  /\ v /= moduleN
  /\ moduleN' = v
  /\ wrote' = TRUE
  /\ UNCHANGED <<renders, lastBody, effectRuns, mountRuns, destroyRuns>>

Next ==
  \/ Render
  \/ \E v \in 0..MaxN : WriteModule(v)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ renders \in 0..MaxRuns
  /\ moduleN \in 0..MaxN
  /\ lastBody \in (0..MaxN) \cup {Never}
  /\ effectRuns \in 0..1
  /\ mountRuns \in 0..1
  /\ destroyRuns \in 0..MaxRuns
  /\ wrote \in BOOLEAN

EffectsSkip ==
  effectRuns = 0

MountSkip ==
  mountRuns = 0

DestroyEachRender ==
  destroyRuns = renders

RenderSeesModule ==
  renders > 0 => lastBody = moduleN \/ wrote

LeakAcrossRenders ==
  renders > 0 /\ ~wrote => lastBody = moduleN
====
