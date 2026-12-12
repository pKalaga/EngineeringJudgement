#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CliError,
  EXIT,
  compareStrings,
  parseCliArgs,
  readJsonFile,
  readTextFile,
  renderOutput,
  runCli,
} from "./lib/cli.mjs";

const USAGE = `Usage:
  node tools/prose-lint.mjs [check] <file1.md> [file2.md ...] [--glossary <glossary.json>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic advisory prose linter for Markdown documents.
Skips YAML frontmatter, fenced code blocks, inline code, and blockquotes so
exact technical data and quotations are never flagged.

Exit codes:
  0  Completed cleanly (check JSON status: ok | adverse)
  1  Advisory findings present under --strict
  2  Invalid input, missing file, malformed glossary, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

const RULES = [
  {
    id: "minimizer",
    pattern: /\b(?:simply|easily|obviously|effortlessly|trivially|trivial|just\s+(?:run|click|add|copy|install|use|pass|call|set|edit))\b/gi,
    suggestion: "Remove minimizing phrasing and state the step or fact directly.",
  },
  {
    id: "latin_abbreviation",
    pattern: /\b(?:e\.g\.|i\.e\.|etc\.)/gi,
    suggestion: "Prefer plain English ('for example', 'that is', or explicit items).",
  },
  {
    id: "expletive_opening",
    pattern: /(?:^|[.!?]\s+)(There (?:is|are|was|were)|It is (?:important|worth|essential|crucial) to note(?: that)?)\b/g,
    suggestion: "Start with the real subject and active verb instead of a dummy subject.",
  },
  {
    id: "stacked_hedge",
    pattern: /\b(?:could|might|may)\s+(?:potentially|possibly|perhaps)\b/gi,
    suggestion: "Use a single honest uncertainty word (for example, 'may') or name the missing evidence.",
  },
  {
    id: "stock_filler",
    pattern: /\b(?:seamless|seamlessly|game-changing|pivotal|delve|tapestry|cutting-edge|best-in-class|state-of-the-art)\b/gi,
    suggestion: "Replace stock praise with the concrete mechanism or measured outcome.",
  },
  {
    id: "nominalization",
    pattern: /\b(?:utilizes?|utilized|utilizing|facilitates?|facilitated|in order to|due to the fact that|at this point in time|make a determination|perform a comparison|perform validation)\b/gi,
    suggestion: "Use a shorter direct verb or connector ('use', 'help', 'to', 'because', 'now', 'decide', 'compare', 'validate').",
  },
  {
    id: "ambiguous_and_or",
    pattern: /\band\/or\b/gi,
    suggestion: "Replace 'and/or' with 'A, B, or both', or split into explicit conditions.",
  },
  {
    id: "non_inclusive_term",
    pattern: /\b(?:whitelists?|whitelisted|blacklists?|blacklisted|sanity checks?|dummy values?|master\/slave)\b/gi,
    suggestion: "Prefer neutral terminology ('allowlist', 'denylist', 'smoke check', 'placeholder', 'main/replica').",
  },
];

const VAGUE_LINK_RE = /\[(here|click here|this link|link|read more|more info|this page|this doc)\]\(([^)\s]+)\)/gi;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function loadGlossaryRules(glossaryDoc) {
  if (!glossaryDoc) return [];
  if (typeof glossaryDoc !== "object" || Array.isArray(glossaryDoc) || glossaryDoc.schema_version !== 1) {
    throw new CliError("Glossary must be a JSON object with schema_version: 1");
  }
  if (!glossaryDoc.terms || typeof glossaryDoc.terms !== "object" || Array.isArray(glossaryDoc.terms)) {
    throw new CliError("Glossary must contain a terms object mapping canonical term -> array of disallowed synonyms");
  }
  const rules = [];
  for (const canonical of Object.keys(glossaryDoc.terms).sort(compareStrings)) {
    const synonyms = glossaryDoc.terms[canonical];
    if (!Array.isArray(synonyms)) {
      throw new CliError(`Glossary entry "${canonical}" must map to an array of strings`);
    }
    for (const syn of synonyms) {
      if (typeof syn !== "string" || !syn.trim()) {
        throw new CliError(`Glossary entry "${canonical}" contains an empty synonym`);
      }
      rules.push({
        canonical,
        id: "glossary_term",
        pattern: new RegExp(`\\b${escapeRegex(syn.trim())}\\b`, "gi"),
        suggestion: `Use the canonical project term "${canonical}" instead of "${syn.trim()}".`,
      });
    }
  }
  return rules;
}

function stripInlineCodeAndUrls(line) {
  // Blank inline code spans (`...`) while keeping line positions stable.
  let cleaned = line.replace(/(`+)([^`]*?)\1/g, (m) => " ".repeat(m.length));
  // Blank link targets ](...) while keeping link text [...] intact.
  cleaned = cleaned.replace(/\]\(([^)]+)\)/g, (m) => "](" + " ".repeat(m.length - 3) + ")");
  return cleaned;
}

export function lintMarkdownText(text, fileLabel, glossaryRules = []) {
  const lines = text.split(/\r?\n/);
  const findings = [];

  let i = 0;
  // Skip leading YAML frontmatter.
  if (lines[0] && lines[0].trim() === "---") {
    for (let j = 1; j < lines.length; j++) {
      if (lines[j].trim() === "---") {
        i = j + 1;
        break;
      }
    }
  }

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (; i < lines.length; i++) {
    const raw = lines[i];
    const lineNum = i + 1;
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    // Skip blockquotes (often contain quoted drafts or external text).
    if (/^\s*>/.test(raw)) continue;

    // 1. Check vague link text on raw line with inline code blanked.
    const noInlineCode = raw.replace(/(`+)([^`]*?)\1/g, (m) => " ".repeat(m.length));
    VAGUE_LINK_RE.lastIndex = 0;
    let linkMatch;
    while ((linkMatch = VAGUE_LINK_RE.exec(noInlineCode)) !== null) {
      findings.push({
        file: fileLabel,
        line: lineNum,
        match: linkMatch[1],
        rule: "vague_link_text",
        suggestion: "Replace generic link text with the name of the destination.",
      });
    }

    // 2. Check prose rules with inline code and URLs blanked.
    const prose = stripInlineCodeAndUrls(raw);
    for (const rule of [...RULES, ...glossaryRules]) {
      rule.pattern.lastIndex = 0;
      let match;
      while ((match = rule.pattern.exec(prose)) !== null) {
        const matchedText = (match[1] || match[0]).trim();
        findings.push({
          file: fileLabel,
          line: lineNum,
          match: matchedText,
          rule: rule.id,
          suggestion: rule.suggestion,
        });
      }
    }
  }

  return findings;
}

export function lintFiles(filePaths, glossaryDoc = null) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new CliError("Provide at least one Markdown file to lint");
  }
  const glossaryRules = loadGlossaryRules(glossaryDoc);
  const cwd = process.cwd();
  const normalizedInputs = filePaths.map((p) => {
    const abs = path.resolve(p);
    const rel = path.relative(cwd, abs);
    const label = !rel.startsWith("..") && !path.isAbsolute(rel)
      ? rel.split(path.sep).join("/")
      : path.basename(abs);
    return { abs, label, raw: p };
  }).sort((a, b) => compareStrings(a.label, b.label));

  const findings = [];
  const filesChecked = [];
  const seenLabels = new Set();

  for (const item of normalizedInputs) {
    if (seenLabels.has(item.label)) continue;
    seenLabels.add(item.label);
    const text = readTextFile(item.raw, "Markdown");
    filesChecked.push(item.label);
    findings.push(...lintMarkdownText(text, item.label, glossaryRules));
  }

  findings.sort((a, b) =>
    compareStrings(a.file, b.file) ||
    (a.line - b.line) ||
    compareStrings(a.rule, b.rule) ||
    compareStrings(a.match, b.match),
  );

  const byRule = {};
  for (const f of findings) {
    byRule[f.rule] = (byRule[f.rule] || 0) + 1;
  }

  return {
    advisory: true,
    caveat: "Advisory surface check only; passing lint does not verify factual accuracy, document structure, or writer voice.",
    counts_by_rule: byRule,
    files_checked: filesChecked,
    finding_count: findings.length,
    findings,
    schema_version: 1,
    status: findings.length > 0 ? "adverse" : "ok",
    tool: "prose-lint",
  };
}

function renderMarkdown(report) {
  const lines = ["# Advisory prose lint report", ""];
  lines.push(`- Status: \`${report.status}\` (${report.finding_count} finding(s) across ${report.files_checked.length} file(s))`);
  lines.push(`- Note: ${report.caveat}`);
  if (report.findings.length > 0) {
    lines.push("", "| File | Line | Rule | Match | Suggestion |");
    lines.push("|---|---|---|---|---|");
    for (const f of report.findings) {
      lines.push(`| \`${f.file}\` | ${f.line} | \`${f.rule}\` | \`${f.match}\` | ${f.suggestion} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["glossary"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const files = positionals[0] === "check" ? positionals.slice(1) : positionals;
  if (files.length === 0) {
    throw new CliError("check requires at least one Markdown file path");
  }
  const glossaryDoc = flags.glossary ? readJsonFile(flags.glossary, "glossary JSON") : null;
  const report = lintFiles(files, glossaryDoc);
  renderOutput(report, renderMarkdown, flags);
  return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
