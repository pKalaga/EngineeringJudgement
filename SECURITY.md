# Security and Sensitive Information

Do not post exposed credentials, internal documents, or exploitable findings in
a public issue.

## Report a sensitive finding

1. Open **Security > Report a vulnerability** on GitHub if private reporting is
   enabled.
2. If private reporting is unavailable, request a private channel without
   including any sensitive content in public text.

Maintainers offer no guaranteed response deadline or paid support.

## Prompt and tool boundaries

This repository distributes Markdown prompts, offline deterministic Node.js
CLIs (`tools/`), synthetic examples, and repository maintenance scripts.

- **Prompts grant no permissions:** Skill files never override your assistant's
  instruction hierarchy or tool approvals. Review commands before running them
  in another codebase.
- **Core CLIs never shell out:** Tools under `tools/` treat input files strictly
  as data and do not import `node:child_process`.
- **Hygiene checks are partial:** `scripts/check_repository.py` flags selected
  credential formats and internal-reference patterns, not every secret type.
  Inspect staged diffs and Git history before publishing; deleting or ignoring
  a file does not scrub it from earlier commits.
