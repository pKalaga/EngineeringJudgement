# Writing Examples and Judgment

These are fictional input-output cases, not reports of real work. Each case
supplies the exact facts the rewrite may use and shows one acceptable outcome,
not the only wording.

## 1. Remove empty framing from a pull request description

Task: Copyedit the description. Return only the revised text.
Context: The reviewer knows the upload client. No other facts are supplied.

Draft:
> This is not just a retry limit. It is a commitment to reliability.
> The client stops after three failed attempts.
> This pivotal change highlights our focus on robust engineering.

Expected output:
> The client stops after three failed attempts.

Judgment: Keep the concrete behavior and delete unsupported slogans. Do not add
unverified claims about latency, outages, or tests.

## 2. Keep a contrast that explains a real boundary

Task: Copyedit a configuration note for developers.
Context: The setting changes retry count only, not per-attempt timeout.

Draft:
> The setting changes the retry limit, not the timeout for each attempt.

Expected output:
> The setting changes the retry limit, not the timeout for each attempt.

Judgment: Leave clear, accurate wording unchanged. Both halves carry needed
information.

## 3. Cut minimizers, dummy subjects, Latin abbreviations, and vague links

Task: Rewrite a developer how-to step.
Context: Developers must run `python3 tools/python/trace.py analyze trace.json` after exporting a Chromium trace. Reference docs live at `https://example.com/determinism`.

Draft:
> There is a simple CLI you can utilize to easily analyze traces (e.g. Chromium exports, etc.). Just click [here](https://example.com/determinism) for details, then simply run `python3 tools/python/trace.py analyze trace.json`.

Expected output:
> Run `python3 tools/python/trace.py analyze trace.json` to inspect a Chromium trace export. See the [determinism contract](https://example.com/determinism) for supported formats and exit codes.

Judgment: Remove `There is`, `utilize`, `easily`, `Just`, `simply`, `e.g.`,
`etc.`, and `[here]`. Lead with the action in second-person imperative and name
the link destination.

## 4. Write a three-part error message

Task: Rewrite a CLI error message for a file overwrite refusal.
Context: Writing `report.json` stopped because the file already exists. Passing `--force` overwrites it, or the user can pass a different `--output` path.

Draft:
> Error: Output operation failed. Please check your file settings.

Expected output:
> Cannot write `report.json` because the file already exists. Pass `--force` to overwrite it or specify another `--output` path.

Judgment: State (1) what failed (`report.json`), (2) why (`already exists`),
and (3) the concrete next step (`--force` or another `--output`).

## 5. Separate mixed document modes (How-to vs. Explanation)

Task: Rewrite a runbook entry that tangles architecture backstory into an incident step.
Context: To roll back, the on-call engineer runs `deployctl rollback --release <id>` and checks `/healthz` returns HTTP 200. History of the deployment pipeline lives at `https://example.com/deploy-architecture`.

Draft:
> In 2024 we migrated from mutable VMs to immutable blue-green builds so rollbacks would be safer. When a bad release happens, there are several things to know about how traffic shifts. You should run `deployctl rollback --release <id>` and make sure `/healthz` is healthy.

Expected output:
> To roll back a failed release:
>
> 1. Run `deployctl rollback --release <id>`.
> 2. Verify that `/healthz` returns HTTP `200`.
>
> For pipeline architecture and traffic-shifting details, see [Deployment architecture](https://example.com/deploy-architecture).

Judgment: Keep the how-to focused on goal, numbered steps, and verification;
link out to architectural explanation instead of delaying the action.

## 6. Open an engineering post with concrete problem and stakes

Task: Rewrite the opening of an engineering blog post.
Context: Filtering a 10,000-row list blocked the main thread for 140 ms because every keystroke rescanned all rows synchronously. Moving filtering onto a precomputed trigram index cut main-thread busy time to 22 ms in the benchmark trace. Memory overhead has not been measured above 50,000 rows.

Draft:
> Let's dive into how we transformed list filtering! Performance is critical for modern web apps. We leveraged innovative indexing strategies to deliver a seamless, blazing-fast experience for users.

Expected output:
> Filtering a 10,000-row list blocked the main thread for 140 ms on every keystroke because the client rescanned every row synchronously.
>
> Building a precomputed trigram index reduced main-thread busy time to 22 ms on the same benchmark trace. Memory overhead above 50,000 rows has not been measured yet.

Judgment: Lead with concrete numbers and the exact mechanism. Cut staged
openings and marketing praise, and keep the unmeasured memory bound visible.

## 7. Replace nested conditional prose with an `If / Then` table

Task: Rewrite a CLI exit-code explanation.
Context: Exit `0` means analysis completed; exit `1` means `--strict` found adverse or incomplete results; exit `2` means invalid input or flags; exit `3` means `--output` already exists without `--force`.

Draft:
> The command returns 0 if analysis completes, unless `--strict` is passed and there are adverse or incomplete results, in which case it returns 1, while invalid inputs or bad flags return 2 and if the output file exists without `--force` it returns 3.

Expected output:
> | Exit code | Meaning |
> |---|---|
> | `0` | Analysis completed (check `status` in output). |
> | `1` | `--strict` found adverse or incomplete results. |
> | `2` | Input, format, or CLI flags are invalid. |
> | `3` | `--output` already exists and `--force` was omitted. |

Judgment: Scannable tables eliminate nested clauses and prevent misreading
conditions.

## 8. Report completion honestly within verified evidence

Task: Reply to a developer after changing `UploadClient`.
Context: `UploadClient` now stops after three failed attempts. `go test ./internal/upload` exited `0`. No integration test or live-service check ran.

Draft:
> All done! Everything works seamlessly now with our robust upload client.

Expected output:
> Integration tests and live-service checks have not run yet.
>
> `UploadClient` now stops after three failed attempts, and `go test ./internal/upload` passed.

Judgment: Put verification limits before good news. Unit tests do not prove
live-service behavior.

## 9. Explain an incident without overstating causation

Task: Rewrite an incident update for an engineering lead.
Context: After deploy `a3f9c1`, checkout p99 rose from 180 ms to 640 ms (caller timeout is 500 ms). The diff changed two stock checks from parallel to sequential. Other causes have not been checked.

Draft:
> Deploy `a3f9c1` definitely caused the checkout outage, highlighting the importance of latency monitoring.

Expected output:
> Checkout p99 rose from 180 ms to 640 ms after deploy `a3f9c1`, exceeding the caller's 500 ms timeout.
>
> The diff changed two stock checks from parallel to sequential execution. That change may explain the increase, but other possible causes have not been checked.

Judgment: Preserve exact measurements and commit ID; downgrade `definitely` to
match the unverified investigation scope.

## 10. Keep voice without inventing personal history

Task: Rewrite a release-planning reply matching the writer's direct conversational voice (`"I'd rather ship the smaller change first."`).
Context: The writer prefers a smaller release so the team has time to watch support requests. No personal history about past launches was supplied.

Draft:
> Honestly? It's not about doing less. I've seen big launches overwhelm support teams too many times. My preference is a smaller release to check support requests.

Expected output:
> I'd prefer the smaller release so we have time to check support requests.

Judgment: Match contraction and tone without fabricating personal anecdotes.

## 11. Preserve exact data, commands, and redactions byte-for-byte

Task: Copyedit a troubleshooting note. Leave code and logs untouched.
Context: A credential was redacted. The log does not prove why authorization failed.

Draft:
> In order to facilitate troubleshooting, utilize the following command:
>
> ```sh
> go test ./internal/upload
> ```
>
> The log below serves as an illustration:
>
> ```text
> 2026-10-06T14:02:00Z ERROR upload failed Authorization=[REDACTED: credential]
> ```

Expected output:
> Run:
>
> ```sh
> go test ./internal/upload
> ```
>
> Error log:
>
> ```text
> 2026-10-06T14:02:00Z ERROR upload failed Authorization=[REDACTED: credential]
> ```

Judgment: Cut filler around exact artifacts while keeping commands, timestamps,
error strings, and redactions byte-for-byte identical.

## 12. Unpack noun stacks and keep helpful connecting words

Task: Rewrite two technical notes for a developer new to the codebase.
Context: (a) When retries run out, the client hides the upstream authentication error. (b) A patch suggested by the reviewer failed for an unknown reason.

Draft:
> (a) The retry budget exhaustion path masks upstream auth failure.
> (b) The patch the reviewer suggested failed.

Expected output:
> (a) When retries run out, the client hides the upstream authentication error.
> (b) The patch that the reviewer suggested failed.

Judgment: Spend a few extra words when they remove noun-stack decoding or
garden-path parsing. Do not invent why authentication or the patch failed.

## 13. Open a README with problem, audience, and scope before implementation

Task: Rewrite the opening of a CLI repository README.
Context: Developers often miss breaking transitive package updates in monorepos and waste hours debugging broken builds. `depcheck-cli` scans local `package.json` files offline and prints reverse-reachability paths and dependency cycles. It is for JavaScript/TypeScript maintainers; it does not install or upgrade packages.

Draft:
> `depcheck-cli` is a zero-dependency Node.js CLI implementing Tarjan's SCC algorithm, BFS reverse reachability, and a custom semver evaluator.

Expected output:
> Changing a shared package in a monorepo often breaks downstream consumers silently or gets blocked by hidden dependency cycles.
>
> `depcheck-cli` helps JavaScript and TypeScript maintainers trace affected local consumers and dependency cycles offline from `package.json` files. It does not install, fetch, or upgrade packages.

Judgment: State the reader's problem, audience, and scope boundary before
naming algorithms or implementation internals.

## 14. Place a destructive warning before the command

Task: Fix the order of a backup-restore instruction.
Context: `db-restore backup.sql` drops and replaces every table in the target database. Operators should run `db-backup` first if they need the current state.

Draft:
> Run `db-restore backup.sql` against the target database.
>
> Note: This command permanently drops all existing tables; take a backup first.

Expected output:
> **Warning:** `db-restore` permanently drops and replaces all existing tables in the target database. Run `db-backup` first if you need to keep the current state.
>
> Run:
>
> ```sh
> db-restore backup.sql
> ```

Judgment: A warning placed after a destructive command arrives too late. State
the consequence and avoidance step before the command.

## 15. Turn a bundled, vague requirement into singular verifiable requirements

Task: Rewrite a specification requirement for a file exporter.
Context: The exporter writes UTF-8 JSON to stdout by default, or to a file when `--output` is passed. If the target file already exists without `--force`, it must exit with code `3` without modifying the file.

Draft:
> The exporter must be fast, user-friendly, and safely write JSON to stdout and/or a file without overwriting data as needed.

Expected output:
> 1. The exporter must write UTF-8 JSON to `stdout` when `--output` is omitted.
> 2. When `--output <path>` is passed and the file exists without `--force`, the exporter must leave the file unchanged and exit with code `3`.

Judgment: Split bundled obligations, cut untestable adjectives (`fast`,
`user-friendly`, `as needed`) and `and/or`, and state exact observable behavior.
