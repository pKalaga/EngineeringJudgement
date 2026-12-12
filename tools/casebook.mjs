#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CliError,
  EXIT,
  compareStrings,
  parseCliArgs,
  readJsonFile,
  renderOutput,
  runCli,
} from "./lib/cli.mjs";

const LEARNER_FIELDS = [
  "companion_exercise",
  "difficulty",
  "domain",
  "id",
  "permitted_context",
  "scenario",
  "task",
  "title",
];

const SPOILER_FIELDS = [
  "counterexample",
  "rubric",
  "scope_limits",
  "worked_explanation",
];

const USAGE = `Usage:
  node tools/casebook.mjs validate <cases-dir> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/casebook.mjs index <cases-dir> [--format json|markdown] [--output <file>] [--force]
  node tools/casebook.mjs export <cases-dir> --mode learner|review [--case <id>] [--format json|markdown] [--output <file>] [--force]

Deterministic engineering-judgment casebook validator, indexer, and exporter.
Learner exports strictly strip worked_explanation, counterexample, scope_limits, and rubric.
Companion exercises are standard runnable tests executed explicitly via node --test.

Exit codes:
  0  Completed cleanly
  1  Validation finding under --strict
  2  Invalid input, missing companion exercise, unknown case id, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

function resolveCasebookRoot(casesDir) {
  const abs = path.resolve(casesDir);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new CliError(`Cases directory does not exist: "${casesDir}"`);
  }
  return abs;
}

export function loadCases(casesDir) {
  const absDir = resolveCasebookRoot(casesDir);
  const baseRoot = path.dirname(absDir);
  const files = fs.readdirSync(absDir)
    .filter((name) => name.endsWith(".json"))
    .sort(compareStrings);
  if (files.length === 0) {
    throw new CliError(`No case JSON files found in "${casesDir}"`);
  }

  const seenIds = new Set();
  const cases = [];

  for (const file of files) {
    const full = path.join(absDir, file);
    const raw = readJsonFile(full, `case "${file}"`);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new CliError(`Case file "${file}" must contain a JSON object`);
    }
    if (raw.schema_version !== 1) {
      throw new CliError(`Case "${file}" must declare schema_version: 1`);
    }
    for (const req of ["id", "title", "domain", "difficulty", "scenario", "task", "worked_explanation"]) {
      if (typeof raw[req] !== "string" || !raw[req].trim()) {
        throw new CliError(`Case "${file}" is missing non-empty string field "${req}"`);
      }
    }
    if (seenIds.has(raw.id)) {
      throw new CliError(`Duplicate case id: "${raw.id}"`);
    }
    seenIds.add(raw.id);

    let companion = null;
    if (raw.companion_exercise !== null && raw.companion_exercise !== undefined) {
      if (typeof raw.companion_exercise !== "string" || !raw.companion_exercise.trim()) {
        throw new CliError(`Case "${raw.id}" companion_exercise must be a non-empty relative path or null`);
      }
      if (path.isAbsolute(raw.companion_exercise) || raw.companion_exercise.includes("..")) {
        throw new CliError(`Case "${raw.id}" companion_exercise must stay within the casebook root`);
      }
      const resolvedExercise = path.resolve(baseRoot, raw.companion_exercise);
      if (!resolvedExercise.startsWith(baseRoot + path.sep) || !fs.existsSync(resolvedExercise)) {
        throw new CliError(`Case "${raw.id}" references missing companion_exercise "${raw.companion_exercise}"`);
      }
      companion = raw.companion_exercise.split(path.sep).join("/");
    }

    const permittedContext = Array.isArray(raw.permitted_context)
      ? raw.permitted_context.map(String)
      : [];
    const rubric = Array.isArray(raw.rubric) ? raw.rubric.map(String) : [];
    if (rubric.length === 0) {
      throw new CliError(`Case "${raw.id}" must declare at least one rubric item`);
    }

    cases.push({
      companion_exercise: companion,
      counterexample: typeof raw.counterexample === "string" ? raw.counterexample.trim() : "",
      difficulty: raw.difficulty.trim(),
      domain: raw.domain.trim(),
      id: raw.id.trim(),
      permitted_context: permittedContext,
      rubric,
      scenario: raw.scenario.trim(),
      scope_limits: typeof raw.scope_limits === "string" ? raw.scope_limits.trim() : "",
      task: raw.task.trim(),
      title: raw.title.trim(),
      worked_explanation: raw.worked_explanation.trim(),
    });
  }

  cases.sort((a, b) => compareStrings(a.id, b.id));
  return cases;
}

export function buildIndex(casesDir) {
  const cases = loadCases(casesDir);
  return {
    case_count: cases.length,
    cases: cases.map((c) => ({
      companion_exercise: c.companion_exercise,
      difficulty: c.difficulty,
      domain: c.domain,
      has_companion_exercise: c.companion_exercise !== null,
      id: c.id,
      title: c.title,
    })),
    schema_version: 1,
    status: "ok",
    tool: "casebook",
  };
}

export function exportCases(casesDir, { mode, caseId = null }) {
  if (mode !== "learner" && mode !== "review") {
    throw new CliError(`export requires --mode learner or --mode review (got "${String(mode)}")`);
  }
  const all = loadCases(casesDir);
  const selected = caseId ? all.filter((c) => c.id === caseId) : all;
  if (caseId && selected.length === 0) {
    throw new CliError(`Unknown case id: "${caseId}"`);
  }

  const allowedKeys = mode === "learner"
    ? LEARNER_FIELDS
    : [...LEARNER_FIELDS, ...SPOILER_FIELDS].sort(compareStrings);

  const packetCases = selected.map((c) => {
    const out = {};
    for (const key of allowedKeys) {
      out[key] = c[key];
    }
    return out;
  });

  return {
    case_count: packetCases.length,
    cases: packetCases,
    mode,
    schema_version: 1,
    spoilers_stripped: mode === "learner",
    status: "ok",
    tool: "casebook",
  };
}

function renderMarkdown(report) {
  const lines = ["# Engineering judgment casebook", ""];
  if (report.mode) {
    lines.push(`- Export mode: \`${report.mode}\` (spoilers stripped: \`${report.spoilers_stripped}\`)`);
    lines.push(`- Cases: ${report.case_count}`);
    for (const c of report.cases) {
      lines.push("", `## ${c.id}: ${c.title}`, "");
      lines.push(`- Domain: \`${c.domain}\` | Difficulty: \`${c.difficulty}\``);
      if (c.companion_exercise) {
        lines.push(`- Companion exercise: \`${c.companion_exercise}\``);
      }
      lines.push("", "### Scenario", "", c.scenario);
      if (c.permitted_context.length > 0) {
        lines.push("", "### Permitted context", "");
        for (const item of c.permitted_context) lines.push(`- ${item}`);
      }
      lines.push("", "### Task", "", c.task);
      if (report.mode === "review") {
        lines.push("", "### Worked explanation", "", c.worked_explanation);
        if (c.counterexample) lines.push("", "### Counterexample", "", c.counterexample);
        if (c.scope_limits) lines.push("", "### Scope limits", "", c.scope_limits);
        lines.push("", "### Review rubric", "");
        for (const item of c.rubric) lines.push(`- ${item}`);
      }
    }
  } else {
    lines.push(`- Cases: ${report.case_count}`);
    lines.push("", "| ID | Title | Domain | Difficulty | Companion exercise |");
    lines.push("|---|---|---|---|---|");
    for (const c of report.cases) {
      lines.push(`| \`${c.id}\` | ${c.title} | \`${c.domain}\` | \`${c.difficulty}\` | ${c.companion_exercise ? `\`${c.companion_exercise}\`` : "prose review"} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["case", "mode"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const command = positionals[0];
  const dirPath = positionals[1];
  if (!dirPath) {
    throw new CliError(`${command} requires a cases directory path`);
  }

  if (command === "validate" || command === "index") {
    const report = buildIndex(dirPath);
    renderOutput(report, renderMarkdown, flags);
    return EXIT.OK;
  }
  if (command === "export") {
    const report = exportCases(dirPath, { caseId: flags.case || null, mode: flags.mode });
    renderOutput(report, renderMarkdown, flags);
    return EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
