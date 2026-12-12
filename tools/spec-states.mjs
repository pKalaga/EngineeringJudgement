#!/usr/bin/env node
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

const DEFAULT_REQUIRED_CATEGORIES = [
  "action_failed",
  "cancelled",
  "empty",
  "loading",
  "partial",
  "permission_denied",
  "post_success_navigation_failed",
];

const FAILURE_CATEGORIES = new Set([
  "action_failed",
  "permission_denied",
  "post_success_navigation_failed",
]);

const USAGE = `Usage:
  node tools/spec-states.mjs validate <spec.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/spec-states.mjs coverage <spec.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/spec-states.mjs render <spec.json> [--output <file>] [--force]
  node tools/spec-states.mjs diff --before <specA.json> --after <specB.json> [--format json|markdown] [--output <file>] [--force]

Deterministic state-machine and failure-path specification checker.
Detects dangling references, unreachable states, unhandled declared failures,
required/excluded conflicts, and missing lifecycle categories (accepting explicit not_applicable).

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Structural defect or incomplete coverage under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

export function analyzeSpec(spec) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new CliError("Specification must be a JSON object");
  }
  if (spec.schema_version !== 1) {
    throw new CliError("Specification schema_version must be 1");
  }
  if (typeof spec.name !== "string" || !spec.name.trim()) {
    throw new CliError("Specification must have a non-empty string name");
  }
  if (typeof spec.initial_state !== "string" || !spec.initial_state.trim()) {
    throw new CliError("Specification must declare initial_state");
  }
  if (!Array.isArray(spec.states) || spec.states.length === 0) {
    throw new CliError("Specification must contain a non-empty states array");
  }
  if (!Array.isArray(spec.transitions)) {
    throw new CliError("Specification must contain a transitions array");
  }

  const states = new Map();
  for (const st of spec.states) {
    if (!st || typeof st !== "object" || typeof st.id !== "string" || !st.id.trim()) {
      throw new CliError("Each state must be an object with a non-empty string id");
    }
    if (states.has(st.id)) {
      throw new CliError(`Duplicate state id: "${st.id}"`);
    }
    if (typeof st.outcome !== "string" || !st.outcome.trim()) {
      throw new CliError(`State "${st.id}" must declare an observable outcome`);
    }
    states.set(st.id, {
      actor: typeof st.actor === "string" ? st.actor : null,
      category: typeof st.category === "string" ? st.category.trim() : null,
      failure: Boolean(st.failure || (st.category && FAILURE_CATEGORIES.has(st.category))),
      id: st.id,
      outcome: st.outcome.trim(),
      terminal: Boolean(st.terminal),
    });
  }

  const findings = [];
  const reviewFlags = [];

  if (!states.has(spec.initial_state)) {
    findings.push({
      code: "dangling_initial_state",
      id: spec.initial_state,
      message: `initial_state "${spec.initial_state}" does not exist in states`,
      severity: "adverse",
    });
  }

  const transitions = [];
  const outgoing = new Map([...states.keys()].map((id) => [id, []]));
  const seenTransitionIds = new Set();

  for (const tr of spec.transitions) {
    if (!tr || typeof tr !== "object" || typeof tr.id !== "string" || !tr.id.trim()) {
      throw new CliError("Each transition must have a non-empty string id");
    }
    if (seenTransitionIds.has(tr.id)) {
      throw new CliError(`Duplicate transition id: "${tr.id}"`);
    }
    seenTransitionIds.add(tr.id);
    if (typeof tr.from !== "string" || typeof tr.to !== "string" || typeof tr.event !== "string" || !tr.event.trim()) {
      throw new CliError(`Transition "${tr.id}" must declare string from, to, and event`);
    }

    const fromValid = states.has(tr.from);
    const toValid = states.has(tr.to);
    if (!fromValid) {
      findings.push({
        code: "dangling_transition_from",
        id: tr.id,
        message: `Transition "${tr.id}" references unknown source state "${tr.from}"`,
        severity: "adverse",
      });
    }
    if (!toValid) {
      findings.push({
        code: "dangling_transition_to",
        id: tr.id,
        message: `Transition "${tr.id}" references unknown target state "${tr.to}"`,
        severity: "adverse",
      });
    }

    const normalized = {
      event: tr.event.trim(),
      from: tr.from,
      guard: typeof tr.guard === "string" ? tr.guard : null,
      id: tr.id,
      idempotency: typeof tr.idempotency === "string" && tr.idempotency.trim() ? tr.idempotency.trim() : null,
      mutation: Boolean(tr.mutation),
      to: tr.to,
    };
    transitions.push(normalized);
    if (fromValid && toValid) {
      outgoing.get(tr.from).push(normalized);
    }

    if (normalized.mutation && !normalized.idempotency) {
      reviewFlags.push({
        code: "mutation_without_idempotency_rule",
        id: normalized.id,
        message: `Mutation transition "${normalized.id}" (${normalized.from} -> ${normalized.to}) has no declared idempotency rule; review duplicate-write behavior (not proof of a runtime defect).`,
      });
    }
  }

  // BFS reachability from initial_state
  const reachable = new Set();
  if (states.has(spec.initial_state)) {
    const queue = [spec.initial_state];
    reachable.add(spec.initial_state);
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const tr of outgoing.get(curr) || []) {
        if (!reachable.has(tr.to)) {
          reachable.add(tr.to);
          queue.push(tr.to);
        }
      }
    }
  }

  const unreachableStates = [...states.keys()]
    .filter((id) => !reachable.has(id))
    .sort(compareStrings);
  for (const id of unreachableStates) {
    findings.push({
      code: "unreachable_state",
      id,
      message: `State "${id}" is unreachable from initial_state "${spec.initial_state}"`,
      severity: "adverse",
    });
  }

  // Unhandled declared failure states (non-terminal failure state with no outgoing recovery/exit)
  const unhandledFailures = [];
  for (const st of [...states.values()].sort((a, b) => compareStrings(a.id, b.id))) {
    if (st.failure && !st.terminal && (outgoing.get(st.id) || []).length === 0) {
      unhandledFailures.push(st.id);
      findings.push({
        code: "unhandled_failure_state",
        id: st.id,
        message: `Non-terminal failure state "${st.id}" has no outgoing recovery or exit transition`,
        severity: "adverse",
      });
    }
  }

  // Required vs excluded and lifecycle category coverage
  const excludedStates = new Set(
    Array.isArray(spec.excluded_states) ? spec.excluded_states.map(String) : [],
  );
  for (const id of [...excludedStates].sort(compareStrings)) {
    if (states.has(id)) {
      findings.push({
        code: "required_excluded_conflict",
        id,
        message: `State "${id}" is declared active in states and also listed in excluded_states`,
        severity: "adverse",
      });
    }
  }

  const notApplicableMap = new Map();
  if (Array.isArray(spec.not_applicable)) {
    for (const item of spec.not_applicable) {
      if (!item || typeof item !== "object" || typeof item.category !== "string" || !item.category.trim()) {
        throw new CliError("Each not_applicable entry must specify a non-empty category");
      }
      if (typeof item.reason !== "string" || !item.reason.trim()) {
        throw new CliError(`not_applicable category "${item.category}" must provide a non-empty reason`);
      }
      notApplicableMap.set(item.category.trim(), item.reason.trim());
    }
  }

  const declaredCategories = new Map();
  for (const st of states.values()) {
    if (st.category) {
      if (!declaredCategories.has(st.category)) declaredCategories.set(st.category, []);
      declaredCategories.get(st.category).push(st.id);
    }
  }

  for (const cat of [...notApplicableMap.keys()].sort(compareStrings)) {
    if (declaredCategories.has(cat)) {
      findings.push({
        code: "required_excluded_conflict",
        id: cat,
        message: `Category "${cat}" is both implemented by state(s) (${declaredCategories.get(cat).sort(compareStrings).join(", ")}) and marked not_applicable`,
        severity: "adverse",
      });
    }
  }

  const requiredCategories = Array.isArray(spec.required_categories)
    ? [...new Set(spec.required_categories.map(String))].sort(compareStrings)
    : [...DEFAULT_REQUIRED_CATEGORIES];

  const categoryCoverage = [];
  const missingCategories = [];
  for (const cat of requiredCategories) {
    if (declaredCategories.has(cat)) {
      categoryCoverage.push({
        category: cat,
        reason: null,
        states: declaredCategories.get(cat).sort(compareStrings),
        status: "covered",
      });
    } else if (notApplicableMap.has(cat)) {
      categoryCoverage.push({
        category: cat,
        reason: notApplicableMap.get(cat),
        states: [],
        status: "not_applicable",
      });
    } else {
      missingCategories.push(cat);
      categoryCoverage.push({
        category: cat,
        reason: null,
        states: [],
        status: "missing",
      });
      findings.push({
        code: "missing_lifecycle_category",
        id: cat,
        message: `Required category "${cat}" has neither a declared state nor an explicit not_applicable reason`,
        severity: "incomplete",
      });
    }
  }

  findings.sort((a, b) =>
    compareStrings(a.code, b.code) || compareStrings(a.id, b.id),
  );
  reviewFlags.sort((a, b) =>
    compareStrings(a.code, b.code) || compareStrings(a.id, b.id),
  );
  transitions.sort((a, b) => compareStrings(a.id, b.id));

  const hasAdverse = findings.some((f) => f.severity === "adverse");
  const hasIncomplete = findings.some((f) => f.severity === "incomplete");
  const status = hasAdverse ? "adverse" : hasIncomplete ? "incomplete" : "ok";

  return {
    category_coverage: categoryCoverage,
    findings,
    initial_state: spec.initial_state,
    missing_categories: missingCategories,
    name: spec.name.trim(),
    review_flags: reviewFlags,
    schema_version: 1,
    state_count: states.size,
    states: [...states.values()].sort((a, b) => compareStrings(a.id, b.id)),
    status,
    tool: "spec-states",
    transition_count: transitions.length,
    transitions,
    unhandled_failures: unhandledFailures,
    unreachable_states: unreachableStates,
  };
}

export function diffSpecs(beforeSpec, afterSpec) {
  const before = analyzeSpec(beforeSpec);
  const after = analyzeSpec(afterSpec);
  const beforeStateIds = new Set(before.states.map((s) => s.id));
  const afterStateIds = new Set(after.states.map((s) => s.id));
  const beforeTrIds = new Set(before.transitions.map((t) => t.id));
  const afterTrIds = new Set(after.transitions.map((t) => t.id));

  return {
    added_states: [...afterStateIds].filter((id) => !beforeStateIds.has(id)).sort(compareStrings),
    added_transitions: [...afterTrIds].filter((id) => !beforeTrIds.has(id)).sort(compareStrings),
    after_status: after.status,
    before_status: before.status,
    name: after.name,
    removed_states: [...beforeStateIds].filter((id) => !afterStateIds.has(id)).sort(compareStrings),
    removed_transitions: [...beforeTrIds].filter((id) => !afterTrIds.has(id)).sort(compareStrings),
    schema_version: 1,
    status: after.status,
    tool: "spec-states",
  };
}

function renderMarkdown(report) {
  const lines = [`# State specification: ${report.name}`, ""];
  lines.push(`- Status: \`${report.status}\``);
  if (report.states) {
    lines.push(`- Initial state: \`${report.initial_state}\``);
    lines.push(`- States: ${report.state_count}, transitions: ${report.transition_count}`);
    lines.push("", "## State diagram", "", "```mermaid", "stateDiagram-v2");
    lines.push(`  [*] --> ${report.initial_state}`);
    for (const tr of report.transitions) {
      const label = tr.guard ? `${tr.event} [${tr.guard}]` : tr.event;
      lines.push(`  ${tr.from} --> ${tr.to}: ${label}`);
    }
    for (const st of report.states) {
      if (st.terminal) lines.push(`  ${st.id} --> [*]`);
    }
    lines.push("```");

    lines.push("", "## Lifecycle category coverage", "");
    lines.push("| Category | Status | States / Reason |");
    lines.push("|---|---|---|");
    for (const c of report.category_coverage) {
      const detail = c.status === "covered"
        ? c.states.map((s) => `\`${s}\``).join(", ")
        : c.reason || "missing";
      lines.push(`| \`${c.category}\` | \`${c.status}\` | ${detail} |`);
    }

    lines.push("", "## Scenario transition matrix", "");
    lines.push("| ID | From | Event | To | Mutation | Idempotency |");
    lines.push("|---|---|---|---|---|---|");
    for (const tr of report.transitions) {
      lines.push(`| \`${tr.id}\` | \`${tr.from}\` | ${tr.event} | \`${tr.to}\` | \`${tr.mutation}\` | ${tr.idempotency ? `\`${tr.idempotency}\`` : "none"} |`);
    }

    if (report.findings.length > 0) {
      lines.push("", "## Findings", "");
      for (const f of report.findings) {
        lines.push(`- [\`${f.code}\`] ${f.message}`);
      }
    }
    if (report.review_flags.length > 0) {
      lines.push("", "## Review flags", "");
      for (const r of report.review_flags) {
        lines.push(`- [\`${r.code}\`] ${r.message}`);
      }
    }
  } else {
    lines.push(`- Added states: ${report.added_states.length ? report.added_states.join(", ") : "none"}`);
    lines.push(`- Removed states: ${report.removed_states.length ? report.removed_states.join(", ") : "none"}`);
    lines.push(`- Added transitions: ${report.added_transitions.length ? report.added_transitions.join(", ") : "none"}`);
    lines.push(`- Removed transitions: ${report.removed_transitions.length ? report.removed_transitions.join(", ") : "none"}`);
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["after", "before"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const command = positionals[0];
  if (command === "validate" || command === "coverage" || command === "render") {
    const specPath = positionals[1];
    if (!specPath) {
      throw new CliError(`${command} requires a specification JSON file path`);
    }
    const report = analyzeSpec(readJsonFile(specPath, "specification JSON"));
    const effectiveFlags = command === "render" ? { ...flags, format: "markdown" } : flags;
    renderOutput(report, renderMarkdown, effectiveFlags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  if (command === "diff") {
    if (!flags.before || !flags.after) {
      throw new CliError("diff requires --before <specA.json> and --after <specB.json>");
    }
    const report = diffSpecs(
      readJsonFile(flags.before, "before spec JSON"),
      readJsonFile(flags.after, "after spec JSON"),
    );
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
