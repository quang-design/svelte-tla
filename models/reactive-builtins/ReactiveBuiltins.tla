---- MODULE ReactiveBuiltins ----
EXTENDS Integers

\* svelte: src/reactivity/map.js:59 SvelteMap
\* svelte: src/reactivity/set.js:53 SvelteSet
\* svelte: src/reactivity/url.js:42 SvelteURL
\* svelte: src/reactivity/date.js:42 SvelteDate
\* svelte: src/reactivity/map.js:189 SvelteMap.set
\* svelte: src/reactivity/index-server.js:1 server stubs are native Map Set URL Date

CONSTANTS MaxRuns

VARIABLES mapOn, setOn, urlOn, dateOn, mapSeen, setSeen, urlSeen, dateSeen, pending, started, writes, flushes

vars == <<mapOn, setOn, urlOn, dateOn, mapSeen, setSeen, urlSeen, dateSeen, pending, started, writes, flushes>>

Init ==
  /\ mapOn = FALSE
  /\ setOn = FALSE
  /\ urlOn = FALSE
  /\ dateOn = FALSE
  /\ mapSeen = FALSE
  /\ setSeen = FALSE
  /\ urlSeen = FALSE
  /\ dateSeen = FALSE
  /\ pending = TRUE
  /\ started = FALSE
  /\ writes = 0
  /\ flushes = 0

MutateMap ==
  /\ ~mapOn
  /\ writes < MaxRuns
  /\ mapOn' = TRUE
  /\ pending' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<setOn, urlOn, dateOn, mapSeen, setSeen, urlSeen, dateSeen, started, flushes>>

MutateSet ==
  /\ ~setOn
  /\ writes < MaxRuns
  /\ setOn' = TRUE
  /\ pending' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<mapOn, urlOn, dateOn, mapSeen, setSeen, urlSeen, dateSeen, started, flushes>>

MutateUrl ==
  /\ ~urlOn
  /\ writes < MaxRuns
  /\ urlOn' = TRUE
  /\ pending' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<mapOn, setOn, dateOn, mapSeen, setSeen, urlSeen, dateSeen, started, flushes>>

MutateDate ==
  /\ ~dateOn
  /\ writes < MaxRuns
  /\ dateOn' = TRUE
  /\ pending' = TRUE
  /\ writes' = writes + 1
  /\ UNCHANGED <<mapOn, setOn, urlOn, mapSeen, setSeen, urlSeen, dateSeen, started, flushes>>

Flush ==
  /\ flushes < MaxRuns
  /\ flushes' = flushes + 1
  /\ started' = TRUE
  /\ IF pending
       THEN /\ pending' = FALSE
            /\ mapSeen' = mapOn
            /\ setSeen' = setOn
            /\ urlSeen' = urlOn
            /\ dateSeen' = dateOn
       ELSE UNCHANGED <<pending, mapSeen, setSeen, urlSeen, dateSeen>>
  /\ UNCHANGED <<mapOn, setOn, urlOn, dateOn, writes>>

Next ==
  \/ MutateMap
  \/ MutateSet
  \/ MutateUrl
  \/ MutateDate
  \/ Flush

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ mapOn \in BOOLEAN
  /\ setOn \in BOOLEAN
  /\ urlOn \in BOOLEAN
  /\ dateOn \in BOOLEAN
  /\ mapSeen \in BOOLEAN
  /\ setSeen \in BOOLEAN
  /\ urlSeen \in BOOLEAN
  /\ dateSeen \in BOOLEAN
  /\ pending \in BOOLEAN
  /\ started \in BOOLEAN
  /\ writes \in 0..MaxRuns
  /\ flushes \in 0..MaxRuns

MapCleanSees ==
  started /\ ~pending => mapSeen = mapOn

SetCleanSees ==
  started /\ ~pending => setSeen = setOn

UrlCleanSees ==
  started /\ ~pending => urlSeen = urlOn

DateCleanSees ==
  started /\ ~pending => dateSeen = dateOn
====
