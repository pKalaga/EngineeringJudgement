---
name: engineering-judgement
description: Make evidence-backed engineering decisions for existing codebases. Use when planning, implementing, debugging, reviewing, or validating code; evaluating architecture, APIs, security, performance, reliability, migrations, or operational risk; or deciding whether work is ready to ship.
---

# Engineering Judgement

Apply disciplined engineering judgment without turning every change into a
ceremony. Map the relevant system, state the intended behavior and invariants,
identify the highest-consequence uncertainty, gather evidence, choose the
smallest sound change, and verify the exact claim before declaring success.

This skill is an original synthesis. The MIT-licensed source artifacts that
informed it live as sibling entries in `skills/`. Other research sources are
linked, not bundled. See
[Sources and license boundaries](../../SOURCES.md) for provenance and license
boundaries, and [Upstream adoption caveats](../../docs/UPSTREAM_CAVEATS.md) for
rules in vendored prompts that apply conditionally rather than dogmatically.
Treat the retained files as selectable workflows, not as instructions to run
every workflow. Follow the host's instruction hierarchy and available tools.

## Non-Negotiable Rules

1. **Observe before inferring.** Read the relevant code, contracts,
   configuration, tests, history, and call paths. Label unresolved facts as
   unknown rather than filling them with assumptions.
2. **Separate fact, inference, and decision.** Evidence establishes facts;
   engineering judgment interprets them; a decision accepts a trade-off.
3. **Preserve explicit invariants.** Name what must remain true across success,
   failure, retry, cancellation, concurrency, migration, and rollback.
4. **Fix causes, not symptoms.** For unexplained behavior, reproduce and trace
   the failure before proposing a fix. Change one causal variable at a time.
5. **Prefer falsifiable behavior.** Derive tests from requirements and
   externally visible contracts. A mock interaction is not a substitute for
   real behavior.
6. **Scale rigor with risk.** Use the smallest workflow that can expose the
   likely failure modes. Escalate for irreversible, security-sensitive,
   high-blast-radius, data-changing, or operationally novel work.
7. **Make uncertainty visible.** Do not convert missing telemetry, unavailable
   tools, skipped tests, or ambiguous requirements into confidence.
8. **Prove completion freshly.** Run the command or inspect the artifact that
   directly proves each completion claim. Do not rely on expected, stale, or
   partial results.

## Start With a Judgment Brief

Before making a consequential change, write a compact internal brief:

```text
Goal:
Observed current behavior:
Required behavior:
Invariants:
Relevant system boundary:
Highest-consequence uncertainty:
Evidence needed:
Risk tier:
```

For a small, local, reversible change, keep this brief to one sentence. For a
risky change, use it as the backbone of the review.

## Risk Tiers

| Tier | Typical change | Minimum rigor |
|---|---|---|
| Low | Prose, comments, formatting, obvious local cleanup | Read the target, preserve conventions, inspect the diff |
| Standard | Local behavior change, bug fix, refactor, dependency-neutral feature | Map the relevant path, test behavior, review the diff, run targeted quality gates |
| High | Auth, authorization, secrets, external input, value transfer, concurrency, persistence, schema/API compatibility, migration, cross-service behavior | Add history and blast-radius review, negative/failure tests, rollback analysis, independent review, security or contract specialists |
| Critical | Irreversible data effects, privileged control plane, cryptography, broad migration, safety/compliance boundary, high-impact outage risk | Require explicit owner-approved invariants, adversarial analysis, staged rollout, observability, recovery rehearsal, and independent verification |

Raise the tier when impact, uncertainty, novelty, or irreversibility increases.
Do not lower it merely because the diff is small.

## Baseline Workflow

### 1. Establish Context

Read only enough of the repository to make the decision sound:

- intent and contributor instructions;
- manifests, entry points, and relevant directory structure;
- implementation, direct callers and callees, state or data access;
- tests and the actual quality-gate commands;
- configuration, deployment, observability, and rollback surfaces when
  applicable;
- recent history for code whose intent or regression origin is unclear.

Produce a compact map of the affected flow. Cite files, symbols, commands, or
commits. Do not create a repository-wide map for a one-file local change.

### 2. Define the Contract

State:

- the user- or system-visible outcome;
- preconditions and postconditions;
- invariants and forbidden states;
- failure behavior, including timeout, retry, cancellation, and partial work;
- compatibility requirements for APIs, events, schemas, stored data, and
  configuration;
- non-functional targets only when measurable.

If the requirement is ambiguous and a wrong assumption would cause
irreversible harm or major rework, stop for clarification. Otherwise choose a
safe default and record it.

### 3. Generate Options

Consider at least:

- the smallest local change;
- reuse of an existing abstraction or repository pattern;
- a broader structural change, only when the local option would preserve the
  root problem;
- doing nothing or deferring, when evidence does not justify complexity.

Compare options on correctness, complexity, reversibility, blast radius,
operability, compatibility, security, performance, and maintenance cost.
Reject speculative flexibility without a concrete requirement.

### 4. Investigate or Implement

For a failure:

1. Reproduce it reliably or capture the strongest available evidence.
2. Trace the bad value or state backward to its origin.
3. Form one specific hypothesis.
4. Run the smallest experiment that can disprove it.
5. Add a regression test that fails for the right reason.
6. Implement the smallest root-cause fix.

For planned behavior:

1. Add or identify a test that expresses the contract.
2. Observe the expected failure when practical.
3. Implement only what is needed to satisfy the behavior and invariants.
4. Refactor after the behavior is green.

Do not add broad catches, silent defaults, test-only production hooks, or
untyped escape hatches to make evidence appear green.

### 5. Review the Change

Read the resulting diff as a reviewer, not as its author.

Check:

- **Correctness:** logic, state transitions, edge cases, error propagation,
  ordering, concurrency, idempotency, and cleanup;
- **Contracts:** callers, consumers, serialization, versioning, migrations,
  backward compatibility, and documentation;
- **Security:** trust boundaries, authorization, input validation, secrets,
  injection, unsafe output, privilege changes, and abuse paths;
- **Reliability:** timeouts, retries, backpressure, partial failure,
  observability, deployment, rollback, and recovery;
- **Performance:** algorithmic cost, I/O amplification, allocation, contention,
  caching, capacity, and evidence against a baseline;
- **Maintainability:** fit with existing patterns, unnecessary abstraction,
  duplication, ownership, and diagnostic clarity;
- **Tests:** behavior rather than implementation choreography, meaningful
  failure modes, integration fidelity, and regression sensitivity.

Report only actionable findings with evidence. Distinguish confirmed defects
from risks that require measurement or owner input.

### 6. Run Conditional Specialist Routes

Use these only when triggered:

| Trigger | Additional route |
|---|---|
| Existing failure or unexplained behavior | Root-cause debugging workflow |
| API, event, schema, or service-boundary change | Compatibility, idempotency, resilience, and consumer-contract review |
| Azure architecture decision | Azure Well-Architected trade-off review |
| Auth, privilege, external input, secrets, crypto, value transfer, or broad blast radius | Differential security review using the chosen base/head range |
| Confirmed vulnerability or bug pattern | Variant search, generalizing one dimension at a time |
| High-risk reachable security boundary | Concrete attacker model and exploit sequence |
| Supported static-analysis tooling exists | Run the repository's configured scanner and triage deterministic output |
| Latency, throughput, capacity, reliability, or cost claim | Establish workload, baseline, target, and before/after measurement |
| Major or merge-bound work | Independent read-only review over an exact range |

A specialist does not replace the baseline. Deduplicate overlapping findings
by the violated invariant and supporting evidence. For test design and mock
boundaries, prefer [`../test-driven-development/writing-good-tests.md`](../test-driven-development/writing-good-tests.md)
over rigid process rituals.

### Deterministic Tools

Keep repeatable calculation in deterministic local scripts and reserve agent
reasoning for interpretation and decisions. When this repository's `tools/`
directory is available, run either the zero-dependency Python 3 CLI
(`tools/python/`) or the Go CLI (`tools/go/cmd/`) instead of doing accounting
by hand (see the [determinism contract](../../docs/DETERMINISM.md)):

| Trigger | Python CLI | Go CLI | What it computes |
|---|---|---|---|
| Regression-test strength or fault-variant review | `python3 tools/python/regression.py` | `go run ./tools/go/cmd/regression` | Baseline health, `killed` / `survived` / `infra_error` / `not_executed` tallies, and detection rates |
| Multi-event failure or async race investigation | `python3 tools/python/timeline.py` | `go run ./tools/go/cmd/timeline` | Per-clock ordering, multi-clock uncertainty, reversed-response/lifecycle anomalies, and hypothesis prediction checks |
| Shared-package or dependency change | `python3 tools/python/impact.py` | `go run ./tools/go/cmd/impact` | Reverse reachability, exact impact paths, Tarjan SCC cycle-grouped migration waves, and semver compatibility |
| Chromium interaction or execution trace review | `python3 tools/python/trace.py` | `go run ./tools/go/cmd/trace` | Merged main-thread busy intervals, exclusive self-time, long-task blocking, network overlap, and comparable deltas |
| Feature or UX state-machine specification | `python3 tools/python/spec_states.py` | `go run ./tools/go/cmd/spec-states` | Dangling/unreachable states, unhandled failure exits, required/excluded conflicts, and Mermaid state diagrams |
| Option portfolio or capacity-constrained sequencing | `python3 tools/python/tradeoffs.py` | `go run ./tools/go/cmd/tradeoffs` | Capacity totals, dependency cycles, priority-rank vs delivery sequence, and explicit weight sensitivity |
| Experiment metrics and guardrail evaluation | `python3 tools/python/experiment.py` | `go run ./tools/go/cmd/experiment` | Denominator validation, rates, deltas, guardrail breaches, and controlled vs observational framing |
| Reusable engineering practice or onboarding cases | `python3 tools/python/casebook.py` | `go run ./tools/go/cmd/casebook` | Indexed cases and spoiler-free `learner` vs `review` exports |
| Documentation or writing review | `python3 tools/python/prose_lint.py` | `go run ./tools/go/cmd/prose-lint` | Advisory surface-friction signals outside code blocks and quotes |

### 7. Verify Before Completion

For each claim:

1. Name the artifact or command that proves it.
2. Run or inspect it freshly.
3. Read the complete relevant output and exit status.
4. Confirm the evidence proves the claim rather than a proxy.
5. State skipped, unavailable, or inconclusive checks plainly.

Examples:

| Claim | Direct evidence |
|---|---|
| Regression fixed | The regression test fails before the fix and passes after it |
| Build works | The repository's build command exits successfully |
| Types are sound | The configured type-check command exits successfully |
| API is compatible | Schema/contract diff plus consumer or compatibility tests |
| Performance improved | Comparable before/after measurement under the defined workload |
| Migration is safe | Forward, rollback/recovery, and representative-data evidence |
| Security finding resolved | Reachability removed or invariant enforced, with a negative test or scanner result |

A passing test suite does not prove an untested requirement. A clean scanner
does not prove absence of vulnerabilities. Coverage is a map, not correctness.

## Judgment Output Contract

For substantial or high-risk work, produce the structured decision brief below.
Do not impose a formal `SHIP | REVISE | HOLD` ceremony on routine low-risk
edits where normal tests and diff inspection are sufficient.

```markdown
## Engineering Judgment

**Decision:** SHIP | REVISE | HOLD
**Risk:** Low | Standard | High | Critical
**Scope:** <system boundary and change range>

### Evidence
- <observed fact with file/symbol/command/commit>

### Invariants
- <what must remain true and whether evidence supports it>

### Findings
- [severity] <defect or risk> — <impact> — <evidence> — <required action>

### Trade-offs
- <chosen option versus rejected alternative and why>

### Verification
- `<command or artifact>` — <result and what it proves>

### Residual Risk
- <unknown, owner decision, skipped check, rollout or rollback condition>
```

Use `SHIP` only when the intended behavior and applicable gates are supported
by evidence. Use `REVISE` when bounded changes can resolve material findings.
Use `HOLD` when requirements, safety, reversibility, or proof are insufficient.

## Severity

| Severity | Meaning |
|---|---|
| Critical | Exploitable, destructive, or outage-scale issue requiring immediate block |
| High | Likely correctness, security, data, compatibility, or operability failure; block shipping |
| Medium | Material risk or maintainability problem with a realistic failure mode |
| Low | Bounded improvement that does not undermine the current decision |

Do not inflate severity to compensate for weak evidence.

## Stop Conditions

Stop and surface the blocker when:

- the required behavior or invariant cannot be determined safely;
- reproduction contradicts the proposed root cause;
- the change expands beyond the approved boundary;
- a migration or destructive action lacks recovery evidence;
- a security-critical path cannot be inspected;
- the proving quality gate is unavailable or fails;
- measured results do not support the performance or reliability claim;
- independent review identifies an unresolved blocking finding.

## Anti-Patterns

- Reviewing from the diff alone when callers, contracts, or history matter.
- Treating repository popularity, prompt confidence, or tool output as proof.
- Fixing the nearest symptom without tracing where invalid state originated.
- Writing production code first and tests that merely confirm its shape.
- Recommending a pattern or service without constraints and alternatives.
- Reporting generic “could be vulnerable” warnings without reachability.
- Claiming scalability without workload, baseline, target, and measurement.
- Running every specialist for every change.
- Declaring completion from partial test output or a stale prior run.
