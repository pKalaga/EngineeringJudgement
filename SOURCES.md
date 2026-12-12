# Sources and license boundaries

The public bundle contains original material and MIT-licensed upstream files.
[`vendor-lock.json`](vendor-lock.json) records exact repositories, commits,
upstream paths, local paths, and SHA-256 checksums for every vendored file and
license. Upstream snapshots are not edited or reformatted.

## Bundled sources

| Source ID | Repository and pinned revision | Included entries |
|---|---|---|
| `awesome-copilot` | [github/awesome-copilot](https://github.com/github/awesome-copilot/tree/f11a4e441c5ff061b4f8ae37952be8c602e4034e) at `f11a4e441c5ff061b4f8ae37952be8c602e4034e` | Acquire codebase knowledge, scanner, references, and templates |
| `superpowers` | [obra/superpowers](https://github.com/obra/superpowers/tree/b36e0829c6d0140e93cfef2ca599b1b07d4a7797) at `b36e0829c6d0140e93cfef2ca599b1b07d4a7797` | Systematic debugging and supporting techniques; test-driven development and testing guidance; verification; requesting code review and template |
| `agents` | [wshobson/agents](https://github.com/wshobson/agents/tree/38e19c20d2b154510b0e624a2e3e186b19b5c527) at `38e19c20d2b154510b0e624a2e3e186b19b5c527` | Comprehensive code reviewer, backend architect, application performance, architect review, before you build and risk checklist |
| `microsoft-skills` | [microsoft/skills](https://github.com/microsoft/skills/tree/7066b58141d8cc66f39356b2ee5bb64d428dcf17) at `7066b58141d8cc66f39356b2ee5bb64d428dcf17` | Cloud solution architect and references |
| `mattpocock-skills` | [mattpocock/skills](https://github.com/mattpocock/skills/tree/6654f6b60cd9d5be8b54c6fafe44346dabeb3b76) at `6654f6b60cd9d5be8b54c6fafe44346dabeb3b76` | Teach, format documents, and agent metadata |

The root `LICENSE` at each pinned revision was retrieved and checked for the
MIT grant and copyright notice. A byte-for-byte copy accompanies every
vendored skill folder. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) maps
those notices to sources. No upstream plugin framework is bundled.

Support files complete workflows that previously referred to missing assets.
Only the selected prompts and their support files are included, not entire
upstream repositories. References to other plugins, tools, or agents remain
upstream context and may require a separate installation.

## Original material

`skills/engineering-judgement/` is an original evidence-first workflow.
It synthesizes general practices rather than concatenating upstream prompts.
`skills/action-oriented-writing/` contains project-authored writing guidance
and fictional examples. The learning exercise and repository tooling are
project-authored material.

Earlier writing provenance identified general influences from William Zinsser's
*On Writing Well*, ASD-STE100, and
[Wikipedia's writing-pattern discussion](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing).
Those works are not vendored, and no book passages or Wikipedia examples are
included. These influences do not grant redistribution rights to those sources.
The project does not claim ASD-STE100 certification.

The repository's earlier provenance record describes these two skills as
original material. That record and a checksum cannot establish copyright
ownership or employer authorization. Submitters must confirm publication
rights; see [CONTRIBUTING.md](CONTRIBUTING.md).

## Research sources excluded from the MIT bundle

The earlier collection included the following Trail of Bits files under
CC-BY-SA-4.0. They are excluded rather than relabeled as MIT or rewritten to
evade share-alike obligations.

All paths below refer to
[trailofbits/skills at `7dee682744c44a5a466c3280644b8439272eed2e`](https://github.com/trailofbits/skills/tree/7dee682744c44a5a466c3280644b8439272eed2e).

| Research artifact | Upstream path |
|---|---|
| Differential review | `plugins/differential-review/skills/differential-review/SKILL.md` |
| Variant analysis | `plugins/variant-analysis/skills/variant-analysis/SKILL.md` |
| CodeQL | `plugins/static-analysis/skills/codeql/SKILL.md` |
| Semgrep | `plugins/static-analysis/skills/semgrep/SKILL.md` |
| SARIF parsing | `plugins/static-analysis/skills/sarif-parsing/SKILL.md` |
| Adversarial modeler | `plugins/differential-review/agents/adversarial-modeler.md` |

If you acquire these separately, preserve their attribution and comply with
their applicable license. They are not catalog entries or dependencies here.
Internal handoffs, personal installation details, notes, and learner records
are also excluded from the public bundle.
