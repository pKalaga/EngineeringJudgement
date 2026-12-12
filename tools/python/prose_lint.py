#!/usr/bin/env python3
"""Deterministic advisory Markdown prose linter CLI."""

from __future__ import annotations

from pathlib import Path
import re
import sys
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.python.lib.cli import (
    CliError,
    EXIT_FINDING,
    EXIT_INVALID,
    EXIT_OK,
    parse_cli_args,
    read_json_file,
    read_text_file,
    render_output,
    run_cli,
)

USAGE = """Usage:
  python3 tools/python/prose_lint.py [check] <file1.md> [file2.md ...] [--glossary <glossary.json>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic advisory prose linter for Markdown documents.
Skips YAML frontmatter, fenced code blocks, inline code, and blockquotes so
exact technical data and quotations are never flagged.

Exit codes:
  0  Completed cleanly (check JSON status: ok | adverse)
  1  Advisory findings present under --strict
  2  Invalid input, missing file, malformed glossary, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""

RULES: tuple[dict[str, Any], ...] = (
    {
        "id": "minimizer",
        "pattern": re.compile(
            r"\b(?:simply|easily|obviously|effortlessly|trivially|trivial|just\s+(?:run|click|add|copy|install|use|pass|call|set|edit))\b",
            re.I,
        ),
        "suggestion": "Remove minimizing phrasing and state the step or fact directly.",
    },
    {
        "id": "latin_abbreviation",
        "pattern": re.compile(r"\b(?:e\.g\.|i\.e\.|etc\.)", re.I),
        "suggestion": "Prefer plain English ('for example', 'that is', or explicit items).",
    },
    {
        "id": "expletive_opening",
        "pattern": re.compile(
            r"(?:^|[.!?]\s+)(There (?:is|are|was|were)|It is (?:important|worth|essential|crucial) to note(?: that)?)\b"
        ),
        "suggestion": "Start with the real subject and active verb instead of a dummy subject.",
    },
    {
        "id": "stacked_hedge",
        "pattern": re.compile(r"\b(?:could|might|may)\s+(?:potentially|possibly|perhaps)\b", re.I),
        "suggestion": "Use a single honest uncertainty word (for example, 'may') or name the missing evidence.",
    },
    {
        "id": "stock_filler",
        "pattern": re.compile(
            r"\b(?:seamless|seamlessly|game-changing|pivotal|delve|tapestry|cutting-edge|best-in-class|state-of-the-art)\b",
            re.I,
        ),
        "suggestion": "Replace stock praise with the concrete mechanism or measured outcome.",
    },
    {
        "id": "nominalization",
        "pattern": re.compile(
            r"\b(?:utilizes?|utilized|utilizing|facilitates?|facilitated|in order to|due to the fact that|at this point in time|make a determination|perform a comparison|perform validation)\b",
            re.I,
        ),
        "suggestion": "Use a shorter direct verb or connector ('use', 'help', 'to', 'because', 'now', 'decide', 'compare', 'validate').",
    },
    {
        "id": "ambiguous_and_or",
        "pattern": re.compile(r"\band/or\b", re.I),
        "suggestion": "Replace 'and/or' with 'A, B, or both', or split into explicit conditions.",
    },
    {
        "id": "non_inclusive_term",
        "pattern": re.compile(
            r"\b(?:whitelists?|whitelisted|blacklists?|blacklisted|sanity checks?|dummy values?|master/slave)\b",
            re.I,
        ),
        "suggestion": "Prefer neutral terminology ('allowlist', 'denylist', 'smoke check', 'placeholder', 'main/replica').",
    },
)

VAGUE_LINK_RE = re.compile(
    r"\[(here|click here|this link|link|read more|more info|this page|this doc)\]\(([^)\s]+)\)",
    re.I,
)
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})")


def _blank_inline_code(line: str) -> str:
    """Replace backtick code spans with equal-length spaces without backreferences."""
    chars = list(line)
    i = 0
    n = len(chars)
    while i < n:
        if chars[i] == "`":
            j = i
            while j < n and chars[j] == "`":
                j += 1
            ticks = j - i
            close = line.find("`" * ticks, j)
            if close != -1:
                for k in range(i, close + ticks):
                    chars[k] = " "
                i = close + ticks
                continue
        i += 1
    return "".join(chars)


def _blank_urls(line: str) -> str:
    return re.sub(r"\]\(([^)]+)\)", lambda m: "](" + " " * (len(m.group(0)) - 3) + ")", line)


def _load_glossary_rules(glossary_doc: Any) -> list[dict[str, Any]]:
    if glossary_doc is None:
        return []
    if not isinstance(glossary_doc, dict) or glossary_doc.get("schema_version") != 1:
        raise CliError("Glossary must be a JSON object with schema_version: 1")
    terms = glossary_doc.get("terms")
    if not isinstance(terms, dict):
        raise CliError("Glossary must contain a terms object mapping canonical term -> array of disallowed synonyms")
    rules: list[dict[str, Any]] = []
    for canonical in sorted(terms):
        syns = terms[canonical]
        if not isinstance(syns, list):
            raise CliError(f'Glossary entry "{canonical}" must map to an array of strings')
        for syn in syns:
            if not isinstance(syn, str) or not syn.strip():
                raise CliError(f'Glossary entry "{canonical}" contains an empty synonym')
            trimmed = syn.strip()
            rules.append({
                "id": "glossary_term",
                "pattern": re.compile(rf"\b{re.escape(trimmed)}\b", re.I),
                "suggestion": f'Use the canonical project term "{canonical}" instead of "{trimmed}".',
            })
    return rules


def lint_markdown_text(
    text: str,
    file_label: str,
    glossary_rules: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    lines = text.splitlines()
    findings: list[dict[str, Any]] = []
    start_idx = 0

    if lines and lines[0].strip() == "---":
        for j in range(1, len(lines)):
            if lines[j].strip() == "---":
                start_idx = j + 1
                break

    in_fence = False
    fence_char = ""
    fence_len = 0
    all_rules = [*RULES, *(glossary_rules or [])]

    for idx in range(start_idx, len(lines)):
        raw = lines[idx]
        line_num = idx + 1
        fm = FENCE_RE.match(raw)
        if fm:
            marker = fm.group(1)
            if not in_fence:
                in_fence = True
                fence_char = marker[0]
                fence_len = len(marker)
            elif marker[0] == fence_char and len(marker) >= fence_len:
                in_fence = False
            continue
        if in_fence or raw.lstrip().startswith(">"):
            continue

        no_inline = _blank_inline_code(raw)
        for lm in VAGUE_LINK_RE.finditer(no_inline):
            findings.append({
                "file": file_label,
                "line": line_num,
                "match": lm.group(1),
                "rule": "vague_link_text",
                "suggestion": "Replace generic link text with the name of the destination.",
            })

        prose = _blank_urls(no_inline)
        for rule in all_rules:
            for m in rule["pattern"].finditer(prose):
                matched = (m.group(1) if m.lastindex else m.group(0)).strip()
                findings.append({
                    "file": file_label,
                    "line": line_num,
                    "match": matched,
                    "rule": rule["id"],
                    "suggestion": rule["suggestion"],
                })
    return findings


def lint_files(file_paths: list[str], glossary_doc: Any = None) -> dict[str, Any]:
    if not file_paths:
        raise CliError("Provide at least one Markdown file to lint")
    glossary_rules = _load_glossary_rules(glossary_doc)
    cwd = Path.cwd().resolve()

    normalized: list[tuple[str, str]] = []
    for raw_path in file_paths:
        resolved = Path(raw_path).resolve()
        try:
            label = resolved.relative_to(cwd).as_posix()
        except ValueError:
            label = resolved.name
        normalized.append((label, raw_path))
    normalized.sort(key=lambda pair: pair[0])

    findings: list[dict[str, Any]] = []
    files_checked: list[str] = []
    seen: set[str] = set()
    for label, raw_path in normalized:
        if label in seen:
            continue
        seen.add(label)
        text = read_text_file(raw_path, "Markdown")
        files_checked.append(label)
        findings.extend(lint_markdown_text(text, label, glossary_rules))

    findings.sort(key=lambda f: (f["file"], f["line"], f["rule"], f["match"]))
    by_rule: dict[str, int] = {}
    for f in findings:
        by_rule[f["rule"]] = by_rule.get(f["rule"], 0) + 1

    return {
        "advisory": True,
        "caveat": "Advisory surface check only; passing lint does not verify factual accuracy, document structure, or writer voice.",
        "counts_by_rule": by_rule,
        "files_checked": files_checked,
        "finding_count": len(findings),
        "findings": findings,
        "schema_version": 1,
        "status": "adverse" if findings else "ok",
        "tool": "prose-lint",
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Advisory prose lint report",
        "",
        f'- Status: `{report["status"]}` ({report["finding_count"]} finding(s) across {len(report["files_checked"])} file(s))',
        f'- Note: {report["caveat"]}',
    ]
    if report["findings"]:
        lines.extend(["", "| File | Line | Rule | Match | Suggestion |", "|---|---|---|---|---|"])
        for f in report["findings"]:
            lines.append(f'| `{f["file"]}` | {f["line"]} | `{f["rule"]}` | `{f["match"]}` | {f["suggestion"]} |')
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(sys.argv[1:], value_flags=("glossary",))
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID
    files = positionals[1:] if positionals[0] == "check" else positionals
    if not files:
        raise CliError("check requires at least one Markdown file path")
    glossary = read_json_file(flags["glossary"], "glossary JSON") if flags.get("glossary") else None
    report = lint_files(files, glossary)
    render_output(report, render_markdown, flags)
    return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK


if __name__ == "__main__":
    run_cli(main, USAGE)
