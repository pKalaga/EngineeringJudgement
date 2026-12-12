# Adapting EngineeringJudgement to Another Repository

Hardcoding one team's build system, telemetry schema, or issue tracker into a
generic toolkit makes it brittle to upgrade and impossible to reuse across
projects. This guide is for maintainers integrating `EngineeringJudgement` into
another codebase or assistant harness.

Keep `EngineeringJudgement` read-only (or vendored at a pinned commit) and
connect your repository at the data boundary. This guide covers input/output
integration only; your repository still owns execution, credentials, and
product conventions. See the [determinism contract](./DETERMINISM.md) for exit
codes and output guarantees.

## Integration boundary

| Capability | What your repository owns | What `EngineeringJudgement` computes (Python or Go CLI) |
|---|---|---|
| Regression strength | Running your real test suite against baseline and faulty variants, then exporting `results.json` (`baseline`, `runs[]`) | `regression` (`tools/python/regression.py` / `tools/go/cmd/regression`) validates the matrix and classifies `killed`, `survived`, `infra_error`, and `not_executed` |
| Failure timelines | Exporting relevant timestamped JSON or JSONL events plus an optional `--map` file | `timeline` (`tools/python/timeline.py` / `tools/go/cmd/timeline`) orders events per clock, flags multi-clock uncertainty and anomalies, and evaluates hypothesis predictions |
| Change impact | Pointing to your workspace `package.json` directory (or exported graph JSON) and optional co-change hints | `impact` (`tools/python/impact.py` / `tools/go/cmd/impact`) computes reverse reachability, explanatory paths, Tarjan SCC waves, and semver compatibility |
| Interaction traces | Capturing Chromium trace JSON through your approved browser or profiler workflow and declaring the scenario envelope | `trace` (`tools/python/trace.py` / `tools/go/cmd/trace`) merges main-thread intervals, computes self-time and long tasks, reports network overlap, and compares compatible runs |
| State specifications | Authoring the state/transition spec and running your product's accessibility or runtime tests | `spec-states` (`tools/python/spec_states.py` / `tools/go/cmd/spec-states`) checks reachability, failure exits, conflicts, and lifecycle coverage, and renders Mermaid diagrams |
| Tradeoffs and experiments | Supplying options, capacity limits, weights, or experiment counts from your planning or analytics owner | `tradeoffs` and `experiment` (`tools/python/` / `tools/go/cmd/`) perform deterministic capacity, dependency, guardrail, and sensitivity calculations |
| Practice casebooks | Authoring sanitized local cases and runnable companion tests using your team's test runner | `casebook` (`tools/python/casebook.py` / `tools/go/cmd/casebook`) validates, indexes, and exports spoiler-free `learner` versus `review` packets |
| Technical writing checks | Supplying Markdown drafts and an optional project `--glossary` file | `prose-lint` (`tools/python/prose_lint.py` / `tools/go/cmd/prose-lint`) flags objective surface friction outside code blocks and quotes as advisory signals |

## Adoption rules

1. **Keep product knowledge in the product repository:** Resolve package
   managers, UI frameworks, telemetry schemas, and permissions from the target
   repository when invoked.
2. **Compose existing owners:** Feed exports from your existing debugger,
   browser runner, co-change checker, or code-review harness into these CLIs
   instead of building a parallel runner.
3. **Preserve upstream license boundaries:** Retain each vendored folder's
   `LICENSE` file when copying from `skills/`, and read the
   [upstream adoption caveats](./UPSTREAM_CAVEATS.md).
4. **Stay proportionate:** Run a calculator when repeatable accounting prevents
   mistakes; skip ceremony on routine low-risk changes.
