# Adapting EngineeringJudgement to Another Repository

This repository is intentionally organization-agnostic and framework-neutral.
Do not fork or modify its core calculators merely to hardcode your repository's
build tool, telemetry schema, issue tracker, or review process. Instead, keep
`EngineeringJudgement` read-only (or vendored at a pinned commit) and connect
your repository at the data boundary.

## Integration boundary

| Capability | What your repository owns | What `EngineeringJudgement` computes |
|---|---|---|
| Regression strength | Running your real test suite against baseline and chosen faulty variants, then exporting `results.json` (`baseline`, `runs[]`) | `tools/regression.mjs` validates the matrix and classifies `killed`, `survived`, `infra_error`, and `not_executed` |
| Failure timelines | Exporting relevant timestamped JSON/JSONL events (from logs, traces, or test harnesses) plus an optional `--map` file | `tools/timeline.mjs` reconstructs per-clock order, flags multi-clock uncertainty and anomalies, and checks hypothesis predictions |
| Change impact | Pointing to your local workspace `package.json` directory (or exported graph JSON) and optional co-change hints | `tools/impact.mjs` computes reverse reachability, explanatory paths, Tarjan SCC waves, and semver compatibility |
| Interaction traces | Capturing Chromium trace JSON through your approved browser/profiler workflow and declaring the scenario envelope | `tools/trace.mjs` merges main-thread intervals, computes self-time and long tasks, reports network overlap, and compares compatible runs |
| State specifications | Authoring the compact state/transition spec and wiring your product's accessibility or runtime checks | `tools/spec-states.mjs` checks reachability, failure exits, conflicts, lifecycle coverage, and renders Mermaid diagrams |
| Tradeoffs and experiments | Supplying options, capacity limits, weights, or experiment counts from your planning/analytics owner | `tools/tradeoffs.mjs` and `tools/experiment.mjs` perform deterministic capacity, dependency, guardrail, and sensitivity math |
| Practice casebooks | Authoring sanitized local cases and runnable companion tests using your team's test runner | `tools/casebook.mjs` validates, indexes, and exports spoiler-free `learner` vs `review` packets |

## Adoption rules

1. **Keep product knowledge in the product repository.** Resolve package managers, UI libraries, telemetry schemas, and permissions from the target repository at invocation time.
2. **Compose existing owners.** If your environment already has a debugger, browser runner, co-change checker, or code-review workflow, feed its exported data into these calculators rather than building a second runner.
3. **Preserve upstream license boundaries.** When copying a vendored folder from `skills/`, retain its accompanying `LICENSE` file and inspect [`docs/UPSTREAM_CAVEATS.md`](./UPSTREAM_CAVEATS.md).
4. **Stay proportionate.** Use a calculator when repeatable accounting prevents errors; skip ceremony on routine low-risk changes.
