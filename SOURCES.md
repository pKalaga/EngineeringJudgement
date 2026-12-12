# Sources and License Boundaries

This repository ships original material alongside unmodified MIT-licensed
upstream snapshots. The [vendor lockfile](vendor-lock.json) records exact
repositories, 40-character commit SHAs, upstream and local paths, and SHA-256
hashes for every vendored file and license.

## Bundled MIT sources

| Source ID | Repository and pinned revision | Included entries |
|---|---|---|
| `awesome-copilot` | [github/awesome-copilot](https://github.com/github/awesome-copilot/tree/f11a4e441c5ff061b4f8ae37952be8c602e4034e) at `f11a4e441c5ff061b4f8ae37952be8c602e4034e` | Acquire codebase knowledge, scanner, references, and templates |
| `superpowers` | [obra/superpowers](https://github.com/obra/superpowers/tree/b36e0829c6d0140e93cfef2ca599b1b07d4a7797) at `b36e0829c6d0140e93cfef2ca599b1b07d4a7797` | Systematic debugging and supporting techniques; test-driven development and testing guidance; verification; requesting code review and template |
| `agents` | [wshobson/agents](https://github.com/wshobson/agents/tree/38e19c20d2b154510b0e624a2e3e186b19b5c527) at `38e19c20d2b154510b0e624a2e3e186b19b5c527` | Comprehensive code reviewer, backend architect, application performance, architect review, before you build and risk checklist |
| `microsoft-skills` | [microsoft/skills](https://github.com/microsoft/skills/tree/7066b58141d8cc66f39356b2ee5bb64d428dcf17) at `7066b58141d8cc66f39356b2ee5bb64d428dcf17` | Cloud solution architect and references |
| `mattpocock-skills` | [mattpocock/skills](https://github.com/mattpocock/skills/tree/6654f6b60cd9d5be8b54c6fafe44346dabeb3b76) at `6654f6b60cd9d5be8b54c6fafe44346dabeb3b76` | Teach, format documents, and agent metadata |

Each source's root `LICENSE` at its pinned commit was verified for the MIT
grant and copyright notice, and an exact copy accompanies every vendored skill
folder. See [Third-party notices](THIRD_PARTY_NOTICES.md) for notice mappings.
Only the selected prompts and their required support files are bundled—never an
upstream plugin runtime.

## Original project material

Project-authored files under the root [MIT License](LICENSE) include:

- `skills/engineering-judgement/` — Original evidence-first workflow synthesizing
  general practices rather than concatenating upstream prompts.
- `skills/action-oriented-writing/` — Original technical and human-facing
  writing skill, quick reference, and fictional examples.
- `skills/human-oriented-technical-writing/` — Original filter-and-transform
  workflow and examples for dense technical documents, PRs, RFCs, and reviews.
- `tools/`, `examples/`, `docs/`, `scripts/`, `tests/`, and `learning-box/` —
  Zero-dependency deterministic CLIs, synthetic fixtures, runnable labs,
  documentation, and repository validation checks.

`skills/action-oriented-writing/` and the prose linter
(`tools/python/prose_lint.py` and `tools/go/cmd/prose-lint`) synthesize widely
published writing principles in original wording without vendoring external
guides, passages, or examples. General conceptual influences include the
[Google Developer Documentation Style Guide](https://developers.google.com/style/),
[Diátaxis](https://diataxis.fr/), the
[MDN Web Docs Writing Style Guide](https://developer.mozilla.org/en-US/docs/MDN/Writing_guidelines/Writing_style_guide),
the [GitLab Documentation Style Guide](https://docs.gitlab.com/development/documentation/styleguide/),
the [Microsoft Writing Style Guide](https://learn.microsoft.com/en-us/style-guide/welcome/),
[GOV.UK Content Design](https://guidance.publishing.service.gov.uk/),
[U.S. Federal Plain Language Guidelines](https://github.com/GSA/plainlanguage.gov),
ISO 24495-1:2023, ISO/IEC/IEEE 26514:2022, ISO/IEC/IEEE 26513:2026,
ISO/IEC/IEEE 26515:2018, ISO/IEC/IEEE 29148:2018, ISO/IEC/IEEE 42010:2022,
ISO/IEC/IEEE 15289:2019, IEC/IEEE 82079-1:2019, ISO 704:2022, ISO 8601,
ASD-STE100, William Zinsser's *On Writing Well*,
[Wikipedia's "Signs of AI writing"](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing),
and [Vale's](https://github.com/errata-ai/vale) prose-linting concepts. These
citations do not claim formal certification or grant rights to those sources.

Provenance records and checksums cannot establish copyright ownership or
employer authorization. Contributors must confirm publication rights before
submitting; see the [contributing guide](CONTRIBUTING.md).

## Research sources excluded from the MIT bundle

The following Trail of Bits files carry a CC-BY-SA-4.0 license and are excluded
rather than relabeled as MIT or rewritten to bypass share-alike obligations.
All paths refer to
[trailofbits/skills at `7dee682744c44a5a466c3280644b8439272eed2e`](https://github.com/trailofbits/skills/tree/7dee682744c44a5a466c3280644b8439272eed2e).

| Research artifact | Upstream path |
|---|---|
| Differential review | `plugins/differential-review/skills/differential-review/SKILL.md` |
| Variant analysis | `plugins/variant-analysis/skills/variant-analysis/SKILL.md` |
| CodeQL | `plugins/static-analysis/skills/codeql/SKILL.md` |
| Semgrep | `plugins/static-analysis/skills/semgrep/SKILL.md` |
| SARIF parsing | `plugins/static-analysis/skills/sarif-parsing/SKILL.md` |
| Adversarial modeler | `plugins/differential-review/agents/adversarial-modeler.md` |

If you obtain these files separately, preserve their attribution and follow
CC-BY-SA-4.0. Private handoffs, personal installation notes, and learner
records are also excluded from this repository.
