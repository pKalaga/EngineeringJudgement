# EngineeringJudgement

Evidence-first engineering workflows and zero-dependency deterministic analysis
tools for engineers and AI coding assistants. Start with a proportional
baseline, offload repeatable accounting to local offline CLIs, and select a
specialist only for the uncertainty that matters.

The repository combines:
- **Skills and prompts (`skills/`):** original baseline and writing skills plus
  pinned MIT-licensed upstream snapshots.
- **Deterministic CLIs (`tools/`):** eight standalone Node.js `.mjs` calculators
  for regression strength, failure timelines, dependency impact, interaction
  traces, state specifications, portfolio tradeoffs, experiment guardrails, and
  spoiler-free learning casebooks.
- **Runnable examples (`examples/`, `learning-box/`):** format-faithful
  synthetic fixtures and behavior-checked practice exercises.

No package installation, daemon, or agent framework is required.

## Start here

1. Read [`engineering-judgement`](skills/engineering-judgement/SKILL.md).
2. Give your assistant the goal, relevant files, constraints, and required behavior.
3. Run the relevant tool under `tools/` for repeatable calculations instead of
   estimating timelines, dependency paths, trace intervals, or variant counts by hand.
4. Load a specialist skill only when its trigger applies, and review
   [`docs/UPSTREAM_CAVEATS.md`](docs/UPSTREAM_CAVEATS.md) for non-dogmatic
   adoption boundaries on vendored prompts.

For example:

```text
Apply skills/engineering-judgement/SKILL.md to this bug.
Reproduce the failure, identify the violated invariant, make the smallest fix,
and run the regression test and relevant repository checks.
Report remaining uncertainty without claiming untested behavior works.
```

If your assistant cannot load skills, provide the relevant prompt as context.
Host instructions and tool permissions take precedence.
Agent prompts keep their upstream filenames and metadata; adapt model names and
dispatch instructions to your host rather than assuming they are portable.
References to upstream plugins or other agents do not install those integrations.

## Deterministic tools

All CLIs run offline on Node.js 18+ with zero external dependencies, canonical
sorted JSON (`--format json`) or Markdown (`--format markdown`), `stdout` by
default, overwrite protection (`--output` refuses overwrite without `--force`),
and standardized exit codes (`0` ok, `1` `--strict` finding, `2` invalid input,
`3` existing output). See [`docs/DETERMINISM.md`](docs/DETERMINISM.md) and
[`docs/ADAPTING.md`](docs/ADAPTING.md).

| Tool | What it computes deterministically | Synthetic example |
|---|---|---|
| [`tools/regression.mjs`](tools/regression.mjs) | Baseline health, `killed` / `survived` / `infra_error` / `not_executed` tallies, and detection rates | [`examples/regression/`](examples/regression/matrix.json) (runnable JS lab via `node examples/regression/run-matrix.mjs`) |
| [`tools/timeline.mjs`](tools/timeline.mjs) | Per-clock ordering, multi-clock uncertainty, reversed-response and unclosed-lifecycle anomalies, and hypothesis checks | [`examples/timeline/`](examples/timeline/stale-response.jsonl) |
| [`tools/impact.mjs`](tools/impact.mjs) | Reverse reachability, exact impact paths, Tarjan SCC cycle-grouped migration waves, semver compatibility, and separate co-change hints | [`examples/impact/`](examples/impact/packages/core/package.json) |
| [`tools/trace.mjs`](tools/trace.mjs) | Merged Chromium main-thread busy intervals (no nested double-counting), exclusive self-time, long-task blocking, network overlap, and deltas | [`examples/trace/`](examples/trace/filter-list-before.json) |
| [`tools/spec-states.mjs`](tools/spec-states.mjs) | Dangling/unreachable states, unhandled failure exits, required/excluded conflicts, lifecycle coverage, and Mermaid state diagrams | [`examples/spec-states/`](examples/spec-states/filtered-list-bulk-archive.json) |
| [`tools/tradeoffs.mjs`](tools/tradeoffs.mjs) | Capacity totals, dependency cycles, priority-rank vs delivery sequence, and user-supplied weight sensitivity | [`examples/tradeoffs/`](examples/tradeoffs/roadmap-options.json) |
| [`tools/experiment.mjs`](tools/experiment.mjs) | Denominator validation, rates, deltas, guardrail breaches, and controlled vs observational framing | [`examples/experiment/`](examples/experiment/faster-search-higher-errors.json) |
| [`tools/casebook.mjs`](tools/casebook.mjs) | Casebook validation, indexing, and spoiler-free `learner` vs `review` exports | [`examples/casebook/`](examples/casebook/cases/001-stale-async-response.json) |

## Catalog

| Entry | Format | Use when |
|---|---|---|
| [Engineering judgement](skills/engineering-judgement/SKILL.md) | Skill, original | Planning, implementing, or deciding whether work can ship |
| [Acquire codebase knowledge](skills/acquire-codebase-knowledge/SKILL.md) | Skill | Mapping or onboarding into an existing repository |
| [Systematic debugging](skills/systematic-debugging/SKILL.md) | Skill | Investigating a failure before choosing a fix |
| [Test-driven development](skills/test-driven-development/SKILL.md) | Skill | Adding behavior with a meaningful regression test |
| [Comprehensive code reviewer](skills/comprehensive-code-reviewer/code-reviewer.md) | Agent prompt | Reviewing correctness and production risks |
| [Cloud solution architect](skills/cloud-solution-architect/SKILL.md) | Skill | Evaluating Azure architecture and trade-offs |
| [Backend architect](skills/backend-architect/backend-architect.md) | Agent prompt | Designing APIs, service boundaries, and resilience |
| [Verification before completion](skills/verification-before-completion/SKILL.md) | Skill | Checking evidence before claiming success |
| [Application performance](skills/application-performance/performance-engineer.md) | Agent prompt | Measuring and addressing performance bottlenecks |
| [Architect review](skills/architect-review/architect-review.md) | Agent prompt | Reviewing system boundaries and quality attributes |
| [Requesting code review](skills/requesting-code-review/SKILL.md) | Skill and template | Preparing an exact change range for independent review |
| [Before you build](skills/before-you-build/SKILL.md) | Skill | Testing demand and adoption assumptions before implementation |
| [Teach](skills/teach/SKILL.md) | Skill | Building a mission-driven learning workspace |
| [Action-oriented writing](skills/action-oriented-writing/SKILL.md) | Skill, original | Writing clear, evidence-grounded text for a reader |

[`catalog.json`](catalog.json) records entry paths, formats, summaries, and
source identifiers. [`SOURCES.md`](SOURCES.md) explains provenance and exclusions.
Required upstream support files are included alongside their prompts.

## Install a skill

Copy the chosen folder into a skill directory supported by your assistant.
Keep its `LICENSE` and support files. For example, if your host supports
`~/.agents/skills`, run from this repository's root:

```sh
mkdir -p ~/.agents/skills
cp -R skills/engineering-judgement ~/.agents/skills/
cp LICENSE ~/.agents/skills/engineering-judgement/LICENSE
```

This is a file-copy example, not a universal registration command.
If that destination already exists, compare it first to avoid merging versions.
Follow your host's documentation for discovery and activation.
Some skills require separate tools: the codebase scanner needs Python and Git;
code-review dispatch needs an assistant that supports independent agents.

## Learning example

[`learning-box/`](learning-box/README.md) contains an MCP boundary exercise and
shared HTML, CSS, and JavaScript assets. Open the
[first lesson](learning-box/mcp-servers/lessons/0001-map-the-mcp-boundary.html)
in a browser. It needs no build, server, or remote script.
Keyword feedback is a recall aid, not proof of conceptual understanding.
Private notes and learner records are deliberately excluded from distribution.

## Validate and contribute

Requires Python 3.10+ and Node.js 18+ for repository checks and deterministic tool tests:

```sh
python3 scripts/check_repository.py
python3 -m unittest discover -s tests -v
node --test tests/*.test.cjs tests/*.test.mjs examples/casebook/exercises/*.test.mjs
```

Checks run offline. They verify the catalog, local links, vendored checksums,
license coverage, zero-dependency CLI determinism, runnable synthetic labs, and
common publication-hygiene patterns. They do not certify ownership, legal
clearance, external link availability, or agent performance.
See [CONTRIBUTING.md](CONTRIBUTING.md) for changes and upstream refreshes.

## License

Original contributions use the [MIT License](LICENSE).
Vendored files retain their upstream MIT licenses and copyright notices;
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
Non-MIT research artifacts are linked in `SOURCES.md`, not redistributed or
relicensed. External documentation and linked projects retain their own terms.

Contributors must have permission to publish their submissions, including any
employer-owned material. The license grants no rights to third-party trademarks
and implies no endorsement by upstream authors or their organizations.
