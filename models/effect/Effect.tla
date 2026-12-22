---- MODULE Effect ----
EXTENDS Integers

CONSTANTS MaxN, MaxRuns

VARIABLES
  n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
  cond, color, depDirty, depRuns, trackColor, seenColor

Never == -1

vars ==
  <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
    cond, color, depDirty, depRuns, trackColor, seenColor>>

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

Write(v) ==
  /\ alive
  /\ v \in 0..MaxN
  /\ v /= n
  /\ n' = v
  /\ dirty' = TRUE
  /\ UNCHANGED <<alive, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 cond, color, depDirty, depRuns, trackColor, seenColor>>

Flush ==
  /\ alive
  /\ dirty
  /\ effectRuns < MaxRuns
  /\ dirty' = FALSE
  /\ lastN' = n
  /\ order' = 1
  /\ IF effectRuns = 0
       THEN /\ effectRuns' = 1
            /\ UNCHANGED <<preRuns, preCleans, effectCleans>>
       ELSE /\ preCleans' = preCleans + 1
            /\ preRuns' = preRuns + 1
            /\ effectCleans' = effectCleans + 1
            /\ effectRuns' = effectRuns + 1
  /\ UNCHANGED <<n, alive, cond, color, depDirty, depRuns, trackColor, seenColor>>

Destroy ==
  /\ alive
  /\ alive' = FALSE
  /\ dirty' = FALSE
  /\ depDirty' = FALSE
  /\ IF effectRuns = 0
       THEN UNCHANGED <<preCleans, effectCleans>>
       ELSE /\ preCleans' = preCleans + 1
            /\ effectCleans' = effectCleans + 1
  /\ UNCHANGED <<n, preRuns, effectRuns, lastN, order, cond, color, depRuns, trackColor, seenColor>>

SetCond(v) ==
  /\ alive
  /\ v \in BOOLEAN
  /\ cond' = v
  /\ depDirty' = TRUE
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 color, depRuns, trackColor, seenColor>>

SetColor(v) ==
  /\ alive
  /\ v \in 0..1
  /\ color' = v
  /\ depDirty' = IF trackColor THEN TRUE ELSE depDirty
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order,
                 cond, depRuns, trackColor, seenColor>>

FlushDeps ==
  /\ alive
  /\ depDirty
  /\ depRuns < MaxRuns
  /\ depDirty' = FALSE
  /\ depRuns' = depRuns + 1
  /\ trackColor' = cond
  /\ seenColor' = IF cond THEN color ELSE seenColor
  /\ UNCHANGED <<n, alive, dirty, preRuns, effectRuns, preCleans, effectCleans, lastN, order, cond, color>>

Next ==
  \/ \E v \in 0..MaxN : Write(v)
  \/ Flush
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

PreBeforeEffect ==
  effectRuns = 0 => preRuns >= 1

PreMatchesEffect ==
  IF effectRuns = 0 THEN preRuns = 1 ELSE preRuns = effectRuns

CleanupOrder ==
  preCleans = effectCleans

DestroyCleans ==
  ~alive => (effectRuns = 0 \/ (preCleans = preRuns /\ effectCleans = effectRuns))

LiveCleans ==
  alive => preCleans = (IF effectRuns = 0 THEN 0 ELSE effectRuns - 1)

OrderPreThenEffect ==
  effectRuns = 0 \/ order = 1

DepsFromLastRun ==
  alive /\ ~depDirty /\ depRuns > 0 => trackColor = cond

LastDepsValue ==
  alive /\ ~dirty /\ effectRuns > 0 => lastN = n
====
