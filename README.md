# EngineeringJudgement

Evidence-first engineering workflows for AI coding assistants. Start with a
proportional baseline, then select a specialist for the uncertainty that matters:
debugging, tests, architecture, performance, review, or communication.

The collection contains original skills and pinned MIT-licensed upstream
snapshots. It is a prompt library, not an executable agent framework.
No package installation is needed to read or use the prompts.

## Start here

1. Read [`engineering-judgement`](skills/engineering-judgement/SKILL.md).
2. Give your assistant the goal, relevant files, constraints, and required behavior.
3. Ask it to apply the baseline and verify each completion claim with fresh evidence.
4. Load a specialist only when the task needs it.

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

Requires Python 3.10+ and Node.js 18+ for repository checks:

```sh
python3 scripts/check_repository.py
python3 -m unittest discover -s tests -v
node --test tests/retrieval-check.test.cjs
```

Checks run offline. They verify the catalog, local links, vendored checksums,
license coverage, and common publication-hygiene patterns. They do not certify
ownership, legal clearance, external link availability, or agent performance.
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
