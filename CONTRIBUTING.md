# Contributing

Make a focused change that improves a workflow, fixes an example, or strengthens
verifiable evidence. Explain the problem, the reader or task affected, and how
you checked the result.

## Publication rights

Submit only material you own or have permission to redistribute under MIT.
Confirm any required employer approval before contributing.
Do not include internal links, private review handoffs, credentials, customer
data, personal learning records, or copied proprietary prompts.
Do not copy book passages or third-party examples without a compatible grant.

Original contributions are offered under the repository's MIT license.
Vendored contributions must retain their upstream copyright and full license.
This collection accepts MIT-licensed snapshots only. Link to incompatible
research sources instead of vendoring them or disguising a derivative as new work.

## Editing

Keep original skills proportional, actionable, and evidence-grounded.
Preserve exact commands, schemas, and technical data when editing prose.
Use relative links for local files and give examples enough context to stand alone.

Do not directly edit or format files recorded in `vendor-lock.json`.
Propose an upstream fix or add clearly separate project-authored guidance.
Keep descriptive agent-prompt filenames; do not relabel every prompt as a skill.
Update `catalog.json` and the README table together when adding or removing entries.
Catalog schema version 2 uses entry objects rather than the former string list.

## Deterministic tools

Every CLI under `tools/` must follow [`docs/DETERMINISM.md`](docs/DETERMINISM.md):
- Use Node.js 18+ built-in modules only (no third-party dependencies).
- Never shell out to arbitrary commands embedded in input files.
- Produce byte-identical sorted JSON for identical inputs and document exit codes (`0`, `1`, `2`, `3`).
- Ship a format-faithful synthetic fixture under `examples/` and unit + subprocess tests under `tests/`.
- Register the CLI in `README.md`, `skills/engineering-judgement/SKILL.md`, and `tests/routing-and-contracts.test.mjs`.

## Vendoring or refreshing upstream files

1. Select a full commit SHA, not a moving branch or tag.
2. Inspect the license at that revision, including file-specific exceptions and
   nested notices. Reject material without a verified MIT grant.
3. Add the source, upstream paths, local paths, and expected SHA-256 values to
   `vendor-lock.json`. Include each skill folder's complete upstream license.
4. Run the opt-in downloader from this repository's root:

   ```sh
   python3 scripts/vendor.py
   ```

5. Review all downloaded changes. The downloader verifies hashes before writing
   and refuses to overwrite existing files whose bytes differ from the lock.
   For an intentional version update, remove only the reviewed old files first.
   It never executes downloaded code.
6. Update `SOURCES.md`, `THIRD_PARTY_NOTICES.md`, and the catalog as needed.
   Run all checks below before opening the pull request.

The lock is a reviewed provenance record, not an independent legal opinion.
Changing a hash to match unexplained local edits defeats its purpose.

## Checks

Use Python 3.10+ and Node.js 18+. No third-party validation packages are required.

```sh
python3 scripts/check_repository.py
python3 -m unittest discover -s tests -v
node --test tests/*.test.cjs tests/*.test.mjs examples/casebook/exercises/*.test.mjs
```

The first command checks local links, catalog metadata, license coverage,
locked upstream bytes, zero-dependency tool rules, and selected sensitive-data patterns.
It does not fetch external URLs or prove that a skill succeeds in every host.
The tests exercise the checker, downloader, learning feedback, all deterministic
CLIs, the runnable regression lab, and the casebook companion exercises.
GitHub Actions runs the same commands.

## Reporting issues

For ordinary bugs, open an issue with the affected file, reproduction, expected
behavior, and observed behavior. Redact private information.
Use [SECURITY.md](SECURITY.md) for sensitive reports rather than a public issue.
