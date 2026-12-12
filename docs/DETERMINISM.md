# Determinism and Epistemic Contract

`EngineeringJudgement` separates repeatable computation from engineering judgment:

- **Deterministic tools (`tools/*.mjs`)** validate structured inputs, merge intervals, trace dependency paths, detect cycles, tally test outcomes, check state coverage, and export clean packets.
- **Engineers and coding agents** frame problems, choose options, interpret root causes, weigh tradeoffs, and make ship decisions.

Tools must never fabricate missing evidence, infer causality from timing overlap, or hide adverse findings behind summary averages.

## Guarantees across every CLI

1. **Zero external dependencies.** Every tool runs offline using Node.js 18+ built-in modules (`node:*`).
2. **Byte-identical output.** Identical inputs and options produce identical normalized output across runs and operating systems. Object keys are sorted using locale-independent code-point order, numbers use fixed decimal rounding, and wall-clock timestamps or machine paths are omitted from analytical payloads.
3. **Standard exit codes:**
   - `0`: Analysis completed (inspect `status`: `ok`, `incomplete`, or `adverse`).
   - `1`: Strict check failed (`--strict` enabled and analytical findings or incomplete required data exist).
   - `2`: Invalid input, unsupported format, incompatible comparison (for example, mismatched units or scenarios), or invalid CLI usage.
   - `3`: `--output` target already exists and `--force` was not passed.
4. **Safe stdout-first I/O.** Pure analysis defaults to `stdout` in JSON (`--format json`) or human-readable Markdown (`--format markdown`). File output requires `--output <path>` and never silently overwrites an existing file.
5. **No arbitrary command execution.** Tools treat input files strictly as data and never shell out to commands embedded in JSON, JSONL, or Markdown inputs.

## Epistemic rules enforced in code

| Condition | Required tool behavior |
|---|---|
| Invalid input or unsupported format | Fail explicitly with exit code `2` and a concrete error message. |
| Missing or unexecuted data | Report `null` or `not_executed` and mark `status: "incomplete"`. Never substitute `0` or count unrun checks as passing. |
| Adverse analytical finding | Report `status: "adverse"` with traceable evidence (for example, surviving faulty variant, breached guardrail, dependency cycle, unhandled failure state). |
| Multi-clock events | Preserve per-clock domains and flag `clock_uncertainty: true`. Never claim causal order across unsynchronized clocks. |
| Overlapping spans or co-changes | Report timing overlap as overlap (not causality) and co-change hints separately from manifest dependency edges. |
| Unknown dependency range syntax | Mark compatibility `unknown` rather than guessing `compatible` or `incompatible`. |
| Observational experiment data | Report descriptive deltas only and disallow causal uplift claims. |
| Learner casebook export | Strip answer explanations, counterexamples, and grading rubrics completely. |
