---- MODULE KitControlFlow ----
EXTENDS Integers

\* kit: src/exports/index.js:75 error
\* kit: src/exports/index.js:90 isHttpError
\* kit: src/exports/index.js:112 redirect
\* kit: src/exports/index.js:129 isRedirect
\* kit: src/runtime/server/page/index.js:268 instanceof Redirect
\* kit: src/runtime/server/data/index.js:103 Redirect rethrown
\* kit: src/runtime/server/page/index.js:392 HttpError status

CONSTANTS MaxRuns

VARIABLES thrown, caught, swallowed, rethrown, handled, runs

vars == <<thrown, caught, swallowed, rethrown, handled, runs>>

Init ==
  /\ thrown = 0
  /\ caught = FALSE
  /\ swallowed = FALSE
  /\ rethrown = FALSE
  /\ handled = 0
  /\ runs = 0

ThrowRedirect ==
  /\ thrown = 0
  /\ runs < MaxRuns
  /\ thrown' = 1
  /\ runs' = runs + 1
  /\ UNCHANGED <<caught, swallowed, rethrown, handled>>

ThrowError ==
  /\ thrown = 0
  /\ runs < MaxRuns
  /\ thrown' = 2
  /\ runs' = runs + 1
  /\ UNCHANGED <<caught, swallowed, rethrown, handled>>

CatchSwallow ==
  /\ thrown /= 0
  /\ ~caught
  /\ handled = 0
  /\ caught' = TRUE
  /\ swallowed' = TRUE
  /\ handled' = 3
  /\ UNCHANGED <<thrown, rethrown, runs>>

CatchRethrow ==
  /\ thrown \in {1, 2}
  /\ ~caught
  /\ handled = 0
  /\ caught' = TRUE
  /\ rethrown' = TRUE
  /\ UNCHANGED <<thrown, swallowed, handled, runs>>

KitHandle ==
  /\ handled = 0
  /\ thrown \in {1, 2}
  /\ ~swallowed
  /\ (~caught \/ rethrown)
  /\ handled' = thrown
  /\ UNCHANGED <<thrown, caught, swallowed, rethrown, runs>>

Reset ==
  /\ handled /= 0
  /\ thrown' = 0
  /\ caught' = FALSE
  /\ swallowed' = FALSE
  /\ rethrown' = FALSE
  /\ handled' = 0
  /\ UNCHANGED runs

Next ==
  \/ ThrowRedirect
  \/ ThrowError
  \/ CatchSwallow
  \/ CatchRethrow
  \/ KitHandle
  \/ Reset

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ thrown \in 0..2
  /\ caught \in BOOLEAN
  /\ swallowed \in BOOLEAN
  /\ rethrown \in BOOLEAN
  /\ handled \in 0..3
  /\ runs \in 0..MaxRuns

SwallowBlocksKit ==
  swallowed => handled = 3 /\ ~rethrown

RedirectOnlyIfRedirect ==
  handled = 1 => thrown = 1 /\ ~swallowed

ErrorOnlyIfHttp ==
  handled = 2 => thrown = 2 /\ ~swallowed

RethrowHandled ==
  rethrown /\ handled /= 0 => handled = thrown

UncaughtHandled ==
  ~caught /\ handled /= 0 => handled = thrown
====
