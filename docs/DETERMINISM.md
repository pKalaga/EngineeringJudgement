# Determinism and Epistemic Contract

Language models drift when performing arithmetic, graph traversal, interval
merging, or test-result accounting by hand, and they often turn missing data
into confident summaries. This contract defines the rules that every CLI under
`tools/` enforces in code so engineers and downstream harnesses get repeatable,
honest outputs.

`EngineeringJudgement` draws one strict boundary:

- **Deterministic CLIs (`tools/python/*.py` and `tools/go/cmd/*`)** validate
  structured inputs, merge intervals, trace dependency paths, detect cycles,
  tally test outcomes, check state coverage, export clean packets, and lint
  surface prose friction.
- **Engineers and coding agents** frame problems, choose options, interpret
  root causes, weigh tradeoffs, and make ship decisions.

Tools never fabricate missing evidence, infer causality from timing overlap, or
hide adverse findings behind summary averages.

## CLI guarantees

1. **Zero external dependencies:** Every Python CLI uses Python 3.10+ standard
   library modules only, and every Go CLI uses Go 1.22+ standard library
   packages only (`go.mod` has zero external `require` entries).
2. **Byte-identical output across languages and platforms:** Identical inputs
   and options produce identical normalized JSON across repeated runs, across
   Python and Go implementations, and across operating systems. Object keys
   sort in locale-independent code-point order, numbers use fixed
   half-away-from-zero decimal rounding, and wall-clock timestamps or machine
   paths stay out of analytical payloads.
3. **Safe stdout-first I/O:** Pure analysis writes JSON (`--format json`) or
   Markdown (`--format markdown`) to `stdout`. File output requires `--output <path>`
   and refuses to overwrite existing files without `--force`.
4. **No arbitrary command execution:** Tools treat input files strictly as data
   and never import `subprocess` (Python) or `os/exec` (Go) or run commands
   embedded in inputs.

## Standard exit codes

| Exit code | Meaning |
|---|---|
| `0` | Analysis completed (inspect `status`: `ok`, `incomplete`, or `adverse`). |
| `1` | `--strict` is enabled and adverse findings or incomplete required data exist. |
| `2` | Input, format, comparison compatibility (such as units or scenarios), or CLI flags are invalid. |
| `3` | `--output` target already exists and `--force` was omitted. |

## Epistemic rules enforced in code

| Condition | Required tool behavior |
|---|---|
| Invalid input or unsupported format | Exit `2` with a concrete error explaining what failed and why. |
| Missing or unexecuted data | Report `null` or `not_executed` and mark `status: "incomplete"`. Never substitute `0` or count unrun checks as passing. |
| Adverse analytical finding | Report `status: "adverse"` with traceable evidence (surviving fault, breached guardrail, dependency cycle, or unhandled failure state). |
| Multi-clock events | Preserve per-clock domains and set `clock_uncertainty: true`. Never claim causal order across unsynchronized clocks. |
| Overlapping spans or co-changes | Label timing overlap as overlap (not causality) and keep co-change hints separate from manifest dependency edges. |
| Unknown dependency range syntax | Classify compatibility as `unknown` instead of guessing `compatible` or `incompatible`. |
| Observational experiment data | Report descriptive deltas only and set `causal_claim_allowed: false`. |
| Learner casebook export | Strip answer explanations, counterexamples, scope limits, and grading rubrics completely. |
| Advisory prose lint | Flag objective surface friction outside code blocks and quotes; state clearly that passing lint does not verify truth, structure, or voice. |
