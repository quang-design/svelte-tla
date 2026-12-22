# kit-forms

Bounded model of form actions with `use:enhance`, fallback `update`, `invalidateAll`, and `applyAction` ordering.

Checked at `MaxRuns=2`.

## @sveltejs/kit@2.70.4

- `src/runtime/app/forms.js:80` `enhance`
- `src/runtime/app/forms.js:99` success resets the form, then `invalidateAll`
- `src/runtime/app/forms.js:116` `applyAction` runs after that invalidation
- `src/runtime/client/client.js:2595` `applyAction`
- `src/runtime/client/client.js:2602` redirect `applyAction` calls `_goto` with `invalidateAll: true`
- `src/runtime/client/client.js:2605` success or failure writes `page.form` and `page.status`

Official docs: [Form actions](https://svelte.dev/docs/kit/form-actions), [`$app/forms`](https://svelte.dev/docs/kit/$app-forms).

On kit 2.70.4 the fallback success path awaits `invalidateAll()` and then `applyAction`. Failure applies the action and does not invalidate. Redirect `applyAction` navigates with `invalidateAll`. Error `applyAction` loads the nearest error page.

## Invariants

TypeOK, SuccessOrder, FailureNoInvalidate, RedirectInvalidates, ErrorPage, ApplyOnDone, SubmittedPending.
