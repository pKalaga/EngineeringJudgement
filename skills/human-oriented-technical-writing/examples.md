# Human-Oriented Technical Writing Examples

These fictional before/after cases demonstrate filtering dense walls of text
and authoring clear engineering artifacts without losing facts or caveats.

## 1. Transform a dense investigation wall of text into logical blocks

Task: Transform raw investigation notes into an engineering summary.

Raw source text:
> So we looked into why the batch exporter keeps timing out on large workspaces
> and first we checked memory usage which looked fine around 180 MB and then we
> checked database connection pooling which had 12 idle connections so that
> wasn't it either. Eventually we saw in the trace that ExportWorker fetches
> permissions one item at a time inside the loop (`GET /acl/{id}`) instead of
> batching them, so a 2,000-item export sends 2,000 sequential HTTP calls taking
> about 42 seconds when the gateway timeout is 30 seconds. We changed
> `ExportWorker.loadPermissions` to call `POST /acl/batch` in chunks of 200
> items, cutting a 2,000-item test export from 42.1 s to 3.4 s in staging. We
> have not tested workspaces above 10,000 items or tested partial 207 batch
> errors yet.

Transformed output:
> ## Summary
>
> Batch exports for 2,000-item workspaces timed out at the 30 s gateway limit
> because `ExportWorker` fetched item permissions sequentially (2,000 HTTP
> requests, 42.1 s). Batching permission lookups into 200-item chunks reduced
> the same staging export to 3.4 s.
>
> ## Root cause and change
>
> `ExportWorker.loadPermissions` previously issued one `GET /acl/{id}` request
> per item inside the export loop. Memory usage (~180 MB) and database pool
> capacity (12 idle connections) showed no saturation, ruling out worker memory
> and pool exhaustion.
>
> The updated loader calls `POST /acl/batch` with chunks of 200 IDs, reducing
> a 2,000-item export from 2,000 sequential round trips to 10 requests.
>
> ## Verification and remaining limits
>
> - **Verified (staging):** 2,000-item export dropped from 42.1 s to 3.4 s.
> - **Not yet tested:** Workspaces larger than 10,000 items.
> - **Not yet tested:** Partial-failure handling (`HTTP 207`) from `POST /acl/batch`.

Judgment: Cut the chronological dead ends from the opening, kept ruled-out
causes in one concise sentence, structured flowing explanation paragraphs, and
isolated verified results from untested gaps in bullets.

## 2. Rewrite a diff-dump PR description for human reviewers

Task: Write a clear PR title and description from supplied change notes.

Draft:
> Title: fix stuff in cache and tests
>
> Updated `cache.py`, `client.py`, and `test_cache.py`. Added a lock and
> changed `get()` so it doesn't return stale entries after `invalidate()`.
> Everything works now and unit tests pass (`pytest tests/test_cache.py`). We
> didn't run the integration suite.

Expected output:
> **Title:** Prevent stale cache reads during concurrent invalidation
>
> **Problem**
> Concurrent calls to `Cache.get()` could observe stale entries while
> `Cache.invalidate()` was in progress.
>
> **What changed**
> - Serialized reads and invalidations in `cache.py` with a per-key lock.
> - Updated `client.py` callers to propagate invalidation errors instead of
>   falling back to cached values.
> - Added concurrent read/invalidation regression coverage in `test_cache.py`.
>
> **Verification and limits**
> - Integration suite has not been run yet.
> - `pytest tests/test_cache.py` passed.

Judgment: Put the unrun check before the passing unit test, named the concrete
behavioral fix in the title, and grouped file changes by purpose.

## 3. Rewrite an abrasive review comment into an actionable engineering note

Task: Improve a code-review comment on a missing server-side permission check.

Draft:
> Why did you only hide the delete button in the UI? Obviously anyone can still
> call `DELETE /items/{id}`. This is completely broken.

Expected output:
> Hiding the delete button prevents accidental clicks, but `DELETE /items/{id}`
> still accepts direct HTTP requests from callers without delete permission.
>
> Add a server-side authorization check in the `DELETE` handler and an API
> regression test confirming an unauthorized caller receives HTTP `403` with
> the item left intact.

Judgment: Focus on the violated security invariant, exact endpoint, and concrete
verification check without questioning the author's intent or using minimizers.

## 4. Respect non-trigger boundaries

Task: A script asks for JSON output matching `{ "status": "ok", "count": 3 }`.

Decision: Do not apply `human-oriented-technical-writing`. Emit the exact
required JSON unchanged.
