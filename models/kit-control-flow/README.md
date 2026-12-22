# kit-control-flow

Bounded model of `redirect()` and `error()`. Both throw. A `try/catch` that does not rethrow after `isRedirect` or `isHttpError` swallows the control-flow exception, so SvelteKit never handles it.

Checked at `MaxRuns=2`.

## @sveltejs/kit@2.70.4

- `src/exports/index.js:75` `error` throws `HttpError`
- `src/exports/index.js:90` `isHttpError`
- `src/exports/index.js:112` `redirect` throws `Redirect`
- `src/exports/index.js:129` `isRedirect`
- `src/runtime/server/page/index.js:268` `instanceof Redirect` becomes a redirect response
- `src/runtime/server/data/index.js:103` data requests rethrow `Redirect`
- `src/runtime/server/page/index.js:392` `HttpError` becomes an error page

Official docs: [`error`](https://svelte.dev/docs/kit/@sveltejs-kit#error), [`redirect`](https://svelte.dev/docs/kit/@sveltejs-kit#redirect), [Errors](https://svelte.dev/docs/kit/errors).

Uncaught `redirect()` is handled as a redirect. Uncaught `error()` is handled as an HTTP error. Catching and rethrowing after `isRedirect` or `isHttpError` preserves that handling. Catching and swallowing leaves `handled=3`.

## Invariants

TypeOK, SwallowBlocksKit, RedirectOnlyIfRedirect, ErrorOnlyIfHttp, RethrowHandled, UncaughtHandled.
