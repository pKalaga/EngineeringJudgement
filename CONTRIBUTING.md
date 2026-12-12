# Contributing

Send focused pull requests that improve a workflow, strengthen a deterministic
tool, or sharpen an example. State the problem, the affected reader or task,
and the exact checks you ran.

## Publication rights

Submit only material that you own or have written permission to publish under
the MIT License, including any employer-approved work. Exclude internal links,
private review handoffs, credentials, customer data, personal learning records,
copied book passages, and proprietary prompts.

Original submissions enter under the repository's [MIT License](LICENSE).
Vendored snapshots must be MIT-licensed and keep their upstream copyright and
full license text. Link to non-MIT research sources instead of copying or
rewording them to bypass license terms.

## Editing skills and documentation

- **Keep prose clear and evidence-grounded:** Follow
  [Action-oriented writing](skills/action-oriented-writing/SKILL.md) and run
  `python3 tools/python/prose_lint.py` (or `go run ./tools/go/cmd/prose-lint`)
  on modified Markdown files as an advisory check.
- **Leave vendored files untouched:** Never edit or reformat files listed in
  [vendor-lock.json](vendor-lock.json). Propose fixes upstream or add separate
  project-authored notes in [Upstream adoption caveats](docs/UPSTREAM_CAVEATS.md).
- **Keep metadata synchronized:** Preserve upstream agent-prompt filenames
  (do not rename every prompt to `SKILL.md`), and update `catalog.json` (schema
  version 2) alongside the README catalog table.
- **Use relative links** for local files so documentation stays portable.

## Adding or updating deterministic tools

Every CLI under `tools/` ships in both Python (`tools/python/`) and Go
(`tools/go/cmd/`) and must follow the [determinism contract](docs/DETERMINISM.md):

- Use Python 3.10+ and Go 1.22+ standard libraries only (no third-party
  packages, no `subprocess` in `tools/python/`, no `os/exec` in `tools/go/`).
- Never execute shell commands embedded in input files.
- Produce byte-identical sorted JSON across both Python and Go implementations
  and implement exit codes `0`, `1`, `2`, and `3`.
- Include a format-faithful synthetic fixture under `examples/`, unit tests in
  `tests/test_tools.py`, and cross-language parity coverage in
  `tests/test_parity_and_contracts.py`.
- Register both CLIs in `README.md` and `skills/engineering-judgement/SKILL.md`.

## Vendoring or refreshing upstream files

1. Pin a full 40-character commit SHA, never a moving branch or tag.
2. Inspect the upstream license at that exact commit, including nested notices
   or exceptions; reject anything without a verified MIT grant.
3. Update `vendor-lock.json` with the source repository, commit SHA, upstream
   and local paths, expected SHA-256 hashes, and each folder's `LICENSE`.
4. Run the opt-in downloader from the repository root:

   ```sh
   python3 scripts/vendor.py
   ```

5. Review every downloaded file. The script checks SHA-256 hashes before
   writing, never executes downloaded code, and refuses to overwrite modified
   local files (remove reviewed old files first during an intentional update).
6. Update `SOURCES.md`, `THIRD_PARTY_NOTICES.md`, and `catalog.json`, then run
   all checks below.

The lockfile records verified provenance, not legal counsel. Never adjust a
hash to hide unexplained local edits.

## Verification checks

Run all checks locally with Python 3.10+, Go 1.22+, and Node.js 18+ (for the
browser feedback test only; no external packages required):

```sh
python3 scripts/check_repository.py
python3 -m unittest discover -s tests -v
python3 -m unittest discover -s examples/casebook/exercises -v
CGO_ENABLED=0 go test ./tools/go/...
node --test tests/retrieval-check.test.cjs
```

`scripts/check_repository.py` checks local links, catalog metadata, MIT
notices, locked upstream hashes, zero-dependency Python/Go tool rules, and
selected sensitive-data patterns; it does not fetch external URLs or verify
host behavior. The test suites cover repository checks, vendoring, all nine
CLIs, Python-versus-Go byte-identical parity, the runnable regression lab,
companion casebook exercises, and browser feedback. GitHub Actions runs the
same commands.

## Reporting issues

Open a public issue for ordinary bugs with the affected file, minimal
reproduction, expected behavior, and observed output (with private details
redacted). For exposed credentials or security findings, follow the
[security policy](SECURITY.md) instead of opening a public issue.
