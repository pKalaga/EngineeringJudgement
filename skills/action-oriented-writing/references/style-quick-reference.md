# Technical Writing Quick Reference

Load this lookup when authoring or revising developer docs, error messages, runbooks, or engineering posts. Treat replacements as review signals, not blind search-and-replace rules.

## Mode boundaries

| Mode | Reader's goal | Must include | Keep out |
|---|---|---|---|
| **Reply / Decision** | Act, approve, or unblock | Answer or failure first, required decision/action, verified evidence, limits | Repeated thread history, ceremonial wrappers |
| **How-to / Runbook** | Complete a specific task | Prerequisites, permissions, numbered steps (`condition -> command`), verification check, recovery | Architectural history, teaching fundamentals |
| **Reference** | Look up exact behavior | Present-tense contract, smallest working example + expected output, parameter/exit-code tables, errors | Long narratives, tutorials, promotional framing |
| **Tutorial** | Build skill safely | Concrete finished result, minimal guided steps, working feedback at each step | Exhaustive option matrices, edge-case detours |
| **Explanation / Engineering Post** | Understand why and tradeoffs | Problem and stakes, mental model or diagram, rejected alternatives, minimal mechanism, measured result and limits | Step-by-step installation boilerplate, unverified victory laps |

## Friction replacements

| Friction pattern | Prefer instead | Why |
|---|---|---|
| `simply`, `just`, `easily`, `obviously`, `trivial` | Remove the word and state the step | Alienates readers when the step fails or feels hard |
| `There is a flag that...`, `There are three reasons...` | Name the actor and verb (`The CLI accepts...`) | Cuts dummy subjects and starts with real meaning |
| `This causes timeouts.` | `This retry loop causes timeouts.` | Resolves ambiguous bare pronouns |
| `Since the cache expired, latency rose.` | `Because the cache expired, latency rose.` | Keeps `since` for time and `because` for cause |
| `e.g.`, `i.e.`, `etc.` | `for example`, `that is`, or explicit items | Clearer for global readers and screen readers |
| `utilize`, `facilitate`, `leverage` | `use`, `help`, `enable` | Direct verbs take less decoding |
| `perform validation`, `make a determination`, `provide support for` | `validate`, `decide`, `support` | Replaces buried verb nominalizations |
| `in order to`, `due to the fact that`, `at this point in time` | `to`, `because`, `now` | Cuts filler without losing meaning |
| `[click here](https://example.com/determinism)`, `[this link](https://example.com/determinism)` | `[Determinism contract](https://example.com/determinism)` | Descriptive links work when scanned or read aloud |
| `could potentially possibly` | `may` or state the missing evidence | Single honest hedge replaces stacked hedges |
| `seamless`, `robust`, `effortless`, `pivotal` | State the measured behavior or mechanism | Replaces sales praise with falsifiable facts |

## Three-part error and warning template

Write user-facing errors and operational warnings in this order:

1. **What failed:** Name the exact operation, file, flag, or limit.
2. **Why (only if known):** State the observed cause; omit guesses.
3. **Next step:** Give the concrete command, fix, or recovery path.

Example:

> Cannot write `report.json` because the file already exists. Pass `--force` to overwrite it or choose another `--output` path.

## Inclusive technical terminology

| Avoid | Prefer |
|---|---|
| `whitelist` / `blacklist` | `allowlist` / `denylist` |
| `master` / `slave` | `main` / `replica` (or `primary` / `secondary`) |
| `dummy value` | `placeholder` or `sample value` |
| `sanity check` | `coherence check`, `smoke check`, or `quick check` |

## Lists, headings, and tables

- **Front-load** every heading, bullet, and table cell with the distinguishing word (`Verify checksums`, not `How to make sure checksums are verified`).
- **Keep lists parallel:** Start every item with the same grammatical form (all verbs or all noun phrases).
- **Punctuate lists consistently:** End full sentences with periods; omit periods on short fragments.
- **Use `If / Then` tables** whenever prose requires more than two branching conditions.
- **Skip catch-all FAQs:** Place each answer at the exact step or section where the reader encounters the question.
