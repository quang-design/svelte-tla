---- MODULE Effect ----
EXTENDS Integers

\* svelte: src/internal/client/reactivity/effects.js:209 user_effect
\* svelte: src/internal/client/reactivity/effects.js:249 user_pre_effect
\* svelte: src/internal/client/reactivity/effects.js:269 effect_root
\* svelte: src/internal/client/reactivity/effects.js:139 EFFECT scheduled DIRTY
\* svelte: src/internal/client/reactivity/effects.js:143 render/pre runs immediately
\* svelte: src/internal/client/reactivity/effects.js:191 effect_tracking
\* svelte: src/internal/client/reactivity/effects.js:449 execute_effect_teardown
\* svelte: src/internal/client/reactivity/effects.js:519 destroy_effect
\* svelte: src/internal/client/reactivity/batch.js:1592 flushSync
\* svelte: src/internal/client/reactivity/batch.js:1062 nested flush
\* svelte: src/internal/client/reactivity/sources.js:148 check_mutation
\* svelte: src/internal/client/runtime.js:1562 untrack
\* svelte: src/internal/client/errors.js:272 flush_sync_in_effect

CONSTANTS MaxN, MaxRuns

VARIABLES
  n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
  cond, color, depDirty, depRuns, trackColor, seenColor,
  innerArmed, innerM, innerDirty, innerRuns,
  sawTracking, sawUntracked

Never == -1

vars ==
  <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
    cond, color, depDirty, depRuns, trackColor, seenColor,
    innerArmed, innerM, innerDirty, innerRuns,
    sawTracking, sawUntracked>>

Init ==
  /\ n = 0
  /\ alive = TRUE
  /\ dirty = TRUE
  /\ preRuns = 1
  /\ effectRuns = 0
  /\ preCleans = 0
  /\ effectCleans = 0
  /\ lastN = Never
  /\ order = 0
  /\ cond = TRUE
  /\ color = 0
  /\ depDirty = TRUE
  /\ depRuns = 0
  /\ trackColor = TRUE
  /\ seenColor = Never
  /\ innerArmed = FALSE
  /\ innerM = 0
  /\ innerDirty = TRUE
  /\ innerRuns = 0
  /\ sawTracking = FALSE
  /\ sawUntracked = FALSE

Write(v) ==
  /\ alive
  /\ v \in 0..MaxN
  /\ v /= n
  /\ n' = v
  /\ dirty' = TRUE
  /\ UNCHANGED <<alive, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 cond, color, depDirty, depRuns, trackColor, seenColor,
                 innerArmed, innerM, innerDirty, innerRuns, sawTracking, sawUntracked>>

Flush ==
  /\ alive
  /\ dirty
  /\ effectRuns < MaxRuns
  /\ dirty' = FALSE
  /\ lastN' = n
  /\ order' = 1
  /\ sawTracking' = TRUE
  /\ sawUntracked' = FALSE
  /\ IF effectRuns = 0
       THEN /\ effectRuns' = 1
            /\ UNCHANGED <<preRuns, preCleans, effectCleans>>
       ELSE /\ preCleans' = preCleans + 1
            /\ preRuns' = preRuns + 1
            /\ effectCleans' = effectCleans + 1
            /\ effectRuns' = effectRuns + 1
  /\ UNCHANGED <<n, alive, cond, color, depDirty, depRuns, trackColor, seenColor,
                 innerArmed, innerM, innerDirty, innerRuns>>

ArmInner ==
  /\ alive
  /\ ~innerArmed
  /\ innerArmed' = TRUE
  /\ innerDirty' = TRUE
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 cond, color, depDirty, depRuns, trackColor, seenColor,
                 innerM, innerRuns, sawTracking, sawUntracked>>

FlushInner ==
  /\ alive
  /\ innerDirty
  /\ innerRuns < MaxRuns
  /\ sawTracking' = TRUE
  /\ sawUntracked' = FALSE
  /\ IF innerArmed /\ innerM = 0
       THEN /\ innerM' = 1
            /\ innerRuns' = innerRuns + 2
            /\ innerDirty' = FALSE
       ELSE /\ innerRuns' = innerRuns + 1
            /\ innerDirty' = FALSE
            /\ UNCHANGED innerM
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 cond, color, depDirty, depRuns, trackColor, seenColor, innerArmed>>

Destroy ==
  /\ alive
  /\ alive' = FALSE
  /\ dirty' = FALSE
  /\ depDirty' = FALSE
  /\ innerDirty' = FALSE
  /\ preCleans' = preCleans + 1
  /\ IF effectRuns = 0
       THEN UNCHANGED effectCleans
       ELSE effectCleans' = effectCleans + 1
  /\ UNCHANGED <<n, preRuns, effectRuns, lastN, order, cond, color, depRuns, trackColor, seenColor,
                 innerArmed, innerM, innerRuns, sawTracking, sawUntracked>>

SetCond(v) ==
  /\ alive
  /\ v \in BOOLEAN
  /\ v /= cond
  /\ cond' = v
  /\ depDirty' = TRUE
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 color, depRuns, trackColor, seenColor,
                 innerArmed, innerM, innerDirty, innerRuns, sawTracking, sawUntracked>>

SetColor(v) ==
  /\ alive
  /\ v \in 0..1
  /\ color' = v
  /\ depDirty' = IF trackColor /\ v /= color THEN TRUE ELSE depDirty
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 cond, depRuns, trackColor, seenColor,
                 innerArmed, innerM, innerDirty, innerRuns, sawTracking, sawUntracked>>

FlushDeps ==
  /\ alive
  /\ depDirty
  /\ depRuns < MaxRuns
  /\ depDirty' = FALSE
  /\ depRuns' = depRuns + 1
  /\ trackColor' = cond
  /\ seenColor' = IF cond THEN color ELSE seenColor
  /\ sawTracking' = TRUE
  /\ sawUntracked' = FALSE
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order, cond, color,
                 innerArmed, innerM, innerDirty, innerRuns>>

Next ==
  \/ \E v \in 0..MaxN : Write(v)
  \/ Flush
  \/ ArmInner
  \/ FlushInner
  \/ Destroy
  \/ \E v \in BOOLEAN : SetCond(v)
  \/ \E v \in 0..1 : SetColor(v)
  \/ FlushDeps

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ n \in 0..MaxN
  /\ alive \in BOOLEAN
  /\ dirty \in BOOLEAN
  /\ preRuns \in 1..(MaxRuns + 1)
  /\ effectRuns \in 0..MaxRuns
  /\ preCleans \in 0..(MaxRuns + 1)
  /\ effectCleans \in 0..(MaxRuns + 1)
  /\ lastN \in (0..MaxN) \cup {Never}
  /\ order \in 0..2
  /\ cond \in BOOLEAN
  /\ color \in 0..1
  /\ depDirty \in BOOLEAN
  /\ depRuns \in 0..MaxRuns
  /\ trackColor \in BOOLEAN
  /\ seenColor \in (0..1) \cup {Never}
  /\ innerArmed \in BOOLEAN
  /\ innerM \in 0..1
  /\ innerDirty \in BOOLEAN
  /\ innerRuns \in 0..(MaxRuns + 1)
  /\ sawTracking \in BOOLEAN
  /\ sawUntracked \in BOOLEAN

PreBeforeEffect ==
  effectRuns = 0 => preRuns >= 1

PreMatchesEffect ==
  IF effectRuns = 0 THEN preRuns = 1 ELSE preRuns = effectRuns

CleanupOrder ==
  alive => preCleans = effectCleans

DestroyCleans ==
  ~alive => (preCleans = preRuns /\ effectCleans = effectRuns)

LiveCleans ==
  alive => /\ preCleans = preRuns - 1
           /\ effectCleans = (IF effectRuns = 0 THEN 0 ELSE effectRuns - 1)

OrderPreThenEffect ==
  effectRuns = 0 \/ order = 1

DepsFromLastRun ==
  alive /\ ~depDirty /\ depRuns > 0 => trackColor = cond

LastDepsValue ==
  alive /\ ~dirty /\ effectRuns > 0 => lastN = n

TrackingInEffect ==
  sawTracking => ~sawUntracked

InnerWriteDrains ==
  alive /\ innerArmed /\ ~innerDirty /\ innerRuns > 0 => innerM = 1

DestroySkipsDirtyRerun ==
  ~alive => ~dirty
====
