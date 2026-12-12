# EngineeringJudgement

AI coding assistants routinely jump to fixes without reproducing root causes,
write mock-heavy tests that pass when production breaks, miscount nested
performance traces or transitive dependency cycles, and hide missing checks
behind confident prose. Prompt-only rulebooks help frame decisions, but prose
alone cannot perform repeatable accounting reliably.

**EngineeringJudgement** gives engineers and AI coding assistants one portable,
MIT-licensed toolkit that pairs evidence-first judgment skills with offline,
zero-dependency deterministic CLIs. Use it in any codebase to separate human or
agent judgment from repeatable calculation.

**What this repository is not:** It is not an agent daemon, runtime framework,
hosted service, or replacement for your repository's own build, test runner, or
CI pipeline.

It ships three standalone layers that require no package installation:

- **Skills and prompts (`skills/`):** Original baseline and writing skills plus
  pinned MIT-licensed upstream snapshots.
- **Deterministic CLIs (`tools/`):** Nine offline tools implemented in both
  zero-dependency **Python 3** (`tools/python/`) and **Go** (`tools/go/cmd/`)
  with byte-identical JSON output for regression strength, failure timelines,
  dependency impact, interaction traces, state specifications, portfolio
  tradeoffs, experiment guardrails, casebook exports, and advisory prose
  linting.
- **Runnable examples (`examples/`, `learning-box/`):** Format-faithful
  fixtures, a runnable fault-variant lab, and behavior-checked exercises.

## Quick start

Run one deterministic check right away using either Python 3.10+ or Go 1.22+:

```sh
# Python (zero build)
python3 tools/python/impact.py affected \
  --manifests-dir examples/impact/packages \
  --changed @demo/core \
  --new-version @demo/core=2.0.0 \
  --format markdown

# Go (exact same flags and byte-identical JSON output)
go run ./tools/go/cmd/impact affected \
  --manifests-dir examples/impact/packages \
  --changed @demo/core \
  --new-version @demo/core=2.0.0 \
  --format markdown
```

Expected output opens with:

```text
# Change-impact report

- Status: `adverse`
- Changed packages: `@demo/core`
- Affected local consumers: 5
- Incompatible ranges: 3 (unknown: 0)
- Cycles in affected subgraph: 1
```

To use the baseline workflow with an AI coding assistant:

1. Read [Engineering judgement](skills/engineering-judgement/SKILL.md).
2. Give your assistant the goal, relevant files, constraints, and required behavior.
3. Run the matching CLI in `tools/` instead of calculating timelines, dependency
   paths, trace intervals, or test-variant tallies by hand.
4. Load a specialist skill only when its trigger applies, and check the
   [upstream adoption caveats](docs/UPSTREAM_CAVEATS.md) before applying rigid
   rules from vendored prompts.

Example prompt:

```text
Apply skills/engineering-judgement/SKILL.md to this bug.
Reproduce the failure, identify the violated invariant, make the smallest fix,
and run the regression test and relevant repository checks.
Report remaining uncertainty without claiming untested behavior works.
```

If your assistant cannot load skills automatically, paste the chosen prompt as
context. Host instructions and tool permissions always take precedence. Agent
prompts keep their upstream filenames and metadata; adapt model names and
dispatch steps to your host. References to upstream plugins or external agents
do not install those integrations.

## Deterministic tools

Every tool ships in both **Python 3.10+** (`tools/python/`) and **Go 1.22+**
(`tools/go/cmd/`). Both versions run offline with zero external dependencies,
produce byte-identical canonical sorted JSON (`--format json`) or Markdown
(`--format markdown`) to `stdout`, and refuse to overwrite `--output` without
`--force`. To compile all nine Go binaries locally, run
`CGO_ENABLED=0 go build -o bin/ ./tools/go/cmd/...`.

See the [determinism contract](docs/DETERMINISM.md) for exit codes and
guarantees, and the [adaptation guide](docs/ADAPTING.md) for connecting another
repository.

| Python CLI | Go CLI | What it computes deterministically | Synthetic example |
|---|---|---|---|
| [`tools/python/regression.py`](tools/python/regression.py) | [`tools/go/cmd/regression`](tools/go/cmd/regression/main.go) | Baseline health, `killed` / `survived` / `infra_error` / `not_executed` tallies, and detection rates | [Regression matrix](examples/regression/matrix.json) (run lab with `python3 examples/regression/run_matrix.py`) |
| [`tools/python/timeline.py`](tools/python/timeline.py) | [`tools/go/cmd/timeline`](tools/go/cmd/timeline/main.go) | Per-clock ordering, multi-clock uncertainty, reversed-response and unclosed-lifecycle anomalies, and hypothesis checks | [Stale-response log](examples/timeline/stale-response.jsonl) |
| [`tools/python/impact.py`](tools/python/impact.py) | [`tools/go/cmd/impact`](tools/go/cmd/impact/main.go) | Reverse reachability, exact impact paths, Tarjan SCC cycle-grouped migration waves, semver compatibility, and separate co-change hints | [Sample workspace](examples/impact/packages/core/package.json) |
| [`tools/python/trace.py`](tools/python/trace.py) | [`tools/go/cmd/trace`](tools/go/cmd/trace/main.go) | Merged Chromium main-thread busy intervals without nested double-counting, self-time attribution, long-task blocking, network overlap, and deltas | [Filter-list trace](examples/trace/filter-list-before.json) |
| [`tools/python/spec_states.py`](tools/python/spec_states.py) | [`tools/go/cmd/spec-states`](tools/go/cmd/spec-states/main.go) | Dangling or unreachable states, unhandled failure exits, required/excluded conflicts, lifecycle coverage, and Mermaid state diagrams | [Bulk-archive spec](examples/spec-states/filtered-list-bulk-archive.json) |
| [`tools/python/tradeoffs.py`](tools/python/tradeoffs.py) | [`tools/go/cmd/tradeoffs`](tools/go/cmd/tradeoffs/main.go) | Capacity totals, dependency cycles, priority-rank versus delivery sequence, and user-supplied weight sensitivity | [Roadmap options](examples/tradeoffs/roadmap-options.json) |
| [`tools/python/experiment.py`](tools/python/experiment.py) | [`tools/go/cmd/experiment`](tools/go/cmd/experiment/main.go) | Denominator validation, rates, deltas, guardrail breaches, and controlled versus observational framing | [Search experiment](examples/experiment/faster-search-higher-errors.json) |
| [`tools/python/casebook.py`](tools/python/casebook.py) | [`tools/go/cmd/casebook`](tools/go/cmd/casebook/main.go) | Casebook validation, indexing, and spoiler-free `learner` versus `review` exports | [Stale-response case](examples/casebook/cases/001-stale-async-response.json) |
| [`tools/python/prose_lint.py`](tools/python/prose_lint.py) | [`tools/go/cmd/prose-lint`](tools/go/cmd/prose-lint/main.go) | Advisory Markdown surface checks (minimizers, vague links, Latin abbreviations, `and/or`, dummy subjects, stacked hedges, legacy terms, glossaries) | [Sample draft](examples/prose-lint/draft-with-friction.md) |

## Skill catalog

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
| [Action-oriented writing](skills/action-oriented-writing/SKILL.md) | Skill, original | Writing clear, scannable, evidence-grounded prose |
| [Human-oriented technical writing](skills/human-oriented-technical-writing/SKILL.md) | Skill, original | Filtering dense walls of technical text into structured engineering docs, PRs, RFCs, and review comments |

The [catalog manifest](catalog.json) records entry paths, formats, summaries,
and source IDs. [Sources and license boundaries](SOURCES.md) documents pinned
revisions and excluded research. Every vendored prompt includes its required
support files and upstream `LICENSE`.

## Install a skill

Copy the skill folder you want into a skill directory that your assistant
supports, keeping its `LICENSE` and support files intact.

**Warning:** Copying into an existing skill directory merges or overwrites
local files without prompting. Check whether the target folder already exists
and compare both versions before running `cp -R`.

If your host reads `~/.agents/skills`, run from this repository's root:

```sh
mkdir -p ~/.agents/skills
cp -R skills/engineering-judgement ~/.agents/skills/
cp LICENSE ~/.agents/skills/engineering-judgement/LICENSE
```

Follow your host's documentation for discovery and activation. Check tool
prerequisites before using a skill: `acquire-codebase-knowledge` needs Python
and Git, and `requesting-code-review` assumes a host that can launch an
independent reviewer.

## Practice and learning

- **Behavior-checked casebooks (`examples/casebook/`):** Run
  `python3 tools/python/casebook.py export examples/casebook/cases --mode learner`
  (or `go run ./tools/go/cmd/casebook export examples/casebook/cases --mode learner`)
  for spoiler-free prompts, and `python3 -m unittest discover -s examples/casebook/exercises -v`
  to run the companion exercises.
- **Browser learning workspace (`learning-box/`):** Open the
  [MCP boundary lesson](learning-box/mcp-servers/lessons/0001-map-the-mcp-boundary.html)
  directly in a browser (no build, server, or remote script). Its keyword check
  is a recall warm-up only, not proof of conceptual mastery. See the
  [learning workspace guide](learning-box/README.md).

## Validate and contribute

Install Python 3.10+ and Go 1.22+ (plus Node.js 18+ only for the browser quiz
test), then run the offline validation suite:

```sh
python3 scripts/check_repository.py
python3 -m unittest discover -s tests -v
python3 -m unittest discover -s examples/casebook/exercises -v
CGO_ENABLED=0 go test ./tools/go/...
node --test tests/retrieval-check.test.cjs
```

These checks verify the catalog, local links, vendored SHA-256 hashes, MIT
notices, zero-dependency CLI determinism, runnable synthetic labs, and selected
publication-hygiene patterns. They do not prove copyright ownership, legal
clearance, external link uptime, or model behavior. Read the
[contributing guide](CONTRIBUTING.md) before opening a pull request.

## License

Original content uses the [MIT License](LICENSE). Vendored files retain their
upstream MIT licenses and copyright notices in
[Third-party notices](THIRD_PARTY_NOTICES.md). Non-MIT research sources are
linked in [Sources and license boundaries](SOURCES.md), not redistributed or
relicensed. Linked external documentation keeps its own terms.

You must have permission to publish any contribution you submit, including
employer-owned material. This license grants no rights to third-party
trademarks and implies no endorsement by upstream authors or organizations.
