---- MODULE KitLoad ----
EXTENDS Integers

\* kit: src/runtime/client/client.js:932 depends
\* kit: src/runtime/client/client.js:2368 invalidate
\* kit: src/runtime/client/client.js:2394 invalidateAll
\* kit: src/runtime/client/client.js:417 _invalidate
\* kit: src/runtime/client/client.js:425 token
\* kit: src/runtime/client/client.js:457 nav_token !== token
\* kit: src/runtime/client/client.js:1087 has_changed
\* kit: src/runtime/client/client.js:1112 invalidated depends
\* kit: src/runtime/server/page/load_data.js:102 server depends
\* kit: src/runtime/server/page/load_data.js:98 server fetch skips uses.dependencies
\* kit: src/runtime/server/page/load_data.js:247 universal SSR depends is noop
\* kit: src/runtime/shared.js:9 validate_depends

CONSTANTS MaxN, MaxRuns

VARIABLES env, kind, source, data, dep, inflight, token, loadTok, stale, runs, skipped, hit

Never == -1

vars == <<env, kind, source, data, dep, inflight, token, loadTok, stale, runs, skipped, hit>>

Init ==
  /\ env = 1
  /\ kind = 0
  /\ source = 0
  /\ data = Never
  /\ dep = FALSE
  /\ inflight = 0
  /\ token = 0
  /\ loadTok = 0
  /\ stale = FALSE
  /\ runs = 0
  /\ skipped = FALSE
  /\ hit = FALSE

SetServer ==
  /\ inflight = 0
  /\ runs = 0
  /\ env' = 0
  /\ UNCHANGED <<kind, source, data, dep, inflight, token, loadTok, stale, runs, skipped, hit>>

SetClient ==
  /\ inflight = 0
  /\ runs = 0
  /\ env' = 1
  /\ UNCHANGED <<kind, source, data, dep, inflight, token, loadTok, stale, runs, skipped, hit>>

WriteSource ==
  /\ inflight = 0
  /\ source < MaxN
  /\ source' = source + 1
  /\ skipped' = FALSE
  /\ hit' = FALSE
  /\ UNCHANGED <<env, kind, data, dep, inflight, token, loadTok, stale, runs>>

StartUniversal ==
  /\ inflight = 0
  /\ runs < MaxRuns
  /\ token < MaxRuns
  /\ kind' = 1
  /\ dep' = FALSE
  /\ inflight' = 1
  /\ token' = token + 1
  /\ loadTok' = token + 1
  /\ stale' = FALSE
  /\ skipped' = FALSE
  /\ hit' = FALSE
  /\ UNCHANGED <<env, source, data, runs>>

StartServer ==
  /\ inflight = 0
  /\ runs < MaxRuns
  /\ token < MaxRuns
  /\ kind' = 2
  /\ dep' = FALSE
  /\ inflight' = 1
  /\ token' = token + 1
  /\ loadTok' = token + 1
  /\ stale' = FALSE
  /\ skipped' = FALSE
  /\ hit' = FALSE
  /\ UNCHANGED <<env, source, data, runs>>

Depends ==
  /\ inflight /= 0
  /\ IF env = 0 /\ kind = 1
       THEN UNCHANGED dep
       ELSE dep' = TRUE
  /\ UNCHANGED <<env, kind, source, data, inflight, token, loadTok, stale, runs, skipped, hit>>

Fetch ==
  /\ inflight /= 0
  /\ IF env = 1 /\ kind = 1
       THEN dep' = TRUE
       ELSE UNCHANGED dep
  /\ UNCHANGED <<env, kind, source, data, inflight, token, loadTok, stale, runs, skipped, hit>>

StartRace ==
  /\ inflight = 1
  /\ token < MaxRuns
  /\ token' = token + 1
  /\ loadTok' = token + 1
  /\ inflight' = 2
  /\ dep' = FALSE
  /\ stale' = FALSE
  /\ UNCHANGED <<env, kind, source, data, runs, skipped, hit>>

FinishStale ==
  /\ inflight = 2
  /\ inflight' = 1
  /\ stale' = TRUE
  /\ UNCHANGED <<env, kind, source, data, dep, token, loadTok, runs, skipped, hit>>

FinishLoad ==
  /\ inflight = 1
  /\ loadTok = token
  /\ data' = source
  /\ runs' = runs + 1
  /\ inflight' = 0
  /\ stale' = FALSE
  /\ UNCHANGED <<env, kind, source, dep, token, loadTok, skipped, hit>>

Invalidate ==
  /\ inflight = 0
  /\ runs > 0
  /\ IF dep /\ runs < MaxRuns /\ token < MaxRuns
       THEN /\ inflight' = 1
            /\ token' = token + 1
            /\ loadTok' = token + 1
            /\ dep' = FALSE
            /\ hit' = TRUE
            /\ skipped' = FALSE
            /\ stale' = FALSE
            /\ UNCHANGED <<env, kind, source, data, runs>>
       ELSE /\ skipped' = TRUE
            /\ hit' = FALSE
            /\ UNCHANGED <<env, kind, source, data, dep, inflight, token, loadTok, stale, runs>>

InvalidateAll ==
  /\ inflight = 0
  /\ runs > 0
  /\ runs < MaxRuns
  /\ token < MaxRuns
  /\ inflight' = 1
  /\ token' = token + 1
  /\ loadTok' = token + 1
  /\ dep' = FALSE
  /\ hit' = TRUE
  /\ skipped' = FALSE
  /\ stale' = FALSE
  /\ UNCHANGED <<env, kind, source, data, runs>>

Next ==
  \/ SetServer
  \/ SetClient
  \/ WriteSource
  \/ StartUniversal
  \/ StartServer
  \/ Depends
  \/ Fetch
  \/ StartRace
  \/ FinishStale
  \/ FinishLoad
  \/ Invalidate
  \/ InvalidateAll

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ env \in 0..1
  /\ kind \in 0..2
  /\ source \in 0..MaxN
  /\ data \in {Never} \cup (0..MaxN)
  /\ dep \in BOOLEAN
  /\ inflight \in 0..2
  /\ token \in 0..MaxRuns
  /\ loadTok \in 0..MaxRuns
  /\ stale \in BOOLEAN
  /\ runs \in 0..MaxRuns
  /\ skipped \in BOOLEAN
  /\ hit \in BOOLEAN

ServerUniversalNoDep ==
  ~(env = 0 /\ kind = 1 /\ dep)

UnreadZero ==
  runs = 0 => data = Never

IdleCommitted ==
  inflight = 0 /\ runs > 0 => data /= Never

RaceToken ==
  inflight = 2 => loadTok = token

StaleDropped ==
  stale => inflight = 1

SkipKeepsIdle ==
  skipped => inflight = 0

HitReruns ==
  hit => inflight = 1 \/ runs > 0
====
