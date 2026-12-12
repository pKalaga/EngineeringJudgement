#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
  CliError,
  EXIT,
  compareStrings,
  parseCliArgs,
  readJsonFile,
  renderOutput,
  round,
  runCli,
} from "./lib/cli.mjs";

const VALID_MODES = new Set(["controlled", "observational"]);
const VALID_ROLES = new Set(["guardrail", "primary", "secondary"]);
const VALID_KINDS = new Set(["mean", "rate"]);
const VALID_DIRECTIONS = new Set(["higher_is_better", "lower_is_better"]);

const USAGE = `Usage:
  node tools/experiment.mjs validate <experiment.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/experiment.mjs analyze <experiment.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic experiment metric and guardrail calculator.
Rejects impossible denominators and incompatible populations, keeps breached
guardrails visible regardless of primary gains, separates controlled vs observational
modes, and leaves statistical confidence unassessed unless supplied.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Breached guardrail, primary regression, or missing required data under --strict
  2  Invalid input, impossible denominators, mixed units/populations, or CLI error
  3  Refused to overwrite existing --output file without --force
`;

function computeArmValue(metric, armName) {
  const arm = metric[armName];
  if (!arm || typeof arm !== "object") {
    return { missing: true, n: null, value: null };
  }
  if (arm.missing === true) {
    return { missing: true, n: null, value: null };
  }
  if (metric.kind === "rate") {
    const num = arm.numerator;
    const den = arm.denominator;
    if (typeof num !== "number" || !Number.isFinite(num) || typeof den !== "number" || !Number.isFinite(den)) {
      throw new CliError(`Metric "${metric.id}" (${armName}) requires finite numeric numerator and denominator`);
    }
    if (num < 0 || den < 0) {
      throw new CliError(`Metric "${metric.id}" (${armName}) cannot have negative counts`);
    }
    if (num > den) {
      throw new CliError(`Metric "${metric.id}" (${armName}) has impossible numerator (${num}) > denominator (${den})`);
    }
    if (den === 0) {
      return { missing: true, n: 0, value: null };
    }
    return { missing: false, n: den, value: round(num / den, 6) };
  }

  // kind === "mean"
  const val = arm.value;
  const n = arm.n;
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new CliError(`Metric "${metric.id}" (${armName}) requires finite numeric value`);
  }
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
    throw new CliError(`Metric "${metric.id}" (${armName}) requires non-negative integer n`);
  }
  if (n === 0) {
    return { missing: true, n: 0, value: null };
  }
  return { missing: false, n, value: round(val, 6) };
}

export function analyzeExperiment(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new CliError("Experiment input must be a JSON object");
  }
  if (doc.schema_version !== 1) {
    throw new CliError("Experiment schema_version must be 1");
  }
  if (typeof doc.name !== "string" || !doc.name.trim()) {
    throw new CliError("Experiment must declare a non-empty string name");
  }
  if (!VALID_MODES.has(doc.mode)) {
    throw new CliError(`Experiment mode must be "controlled" or "observational" (got "${String(doc.mode)}")`);
  }
  if (typeof doc.assignment_unit !== "string" || !doc.assignment_unit.trim()) {
    throw new CliError("Experiment must declare assignment_unit");
  }
  if (!doc.variants || typeof doc.variants !== "object" || !doc.variants.control || !doc.variants.treatment) {
    throw new CliError("Experiment must declare variants.control and variants.treatment");
  }

  const cVar = doc.variants.control;
  const tVar = doc.variants.treatment;
  if (typeof cVar.population !== "string" || typeof tVar.population !== "string" || !cVar.population.trim()) {
    throw new CliError("Control and treatment variants must declare non-empty population identifiers");
  }
  if (cVar.population !== tVar.population) {
    throw new CliError(
      `Incompatible populations between control ("${cVar.population}") and treatment ("${tVar.population}")`,
    );
  }
  if (cVar.assignment_unit && tVar.assignment_unit && cVar.assignment_unit !== tVar.assignment_unit) {
    throw new CliError(
      `Mixed assignment units between control ("${cVar.assignment_unit}") and treatment ("${tVar.assignment_unit}")`,
    );
  }
  if (!Array.isArray(doc.metrics) || doc.metrics.length === 0) {
    throw new CliError("Experiment must declare a non-empty metrics array");
  }

  const seen = new Set();
  const results = [];
  const findings = [];

  for (const metric of doc.metrics) {
    if (!metric || typeof metric !== "object" || typeof metric.id !== "string" || !metric.id.trim()) {
      throw new CliError("Each metric must have a non-empty string id");
    }
    if (seen.has(metric.id)) {
      throw new CliError(`Duplicate metric id: "${metric.id}"`);
    }
    seen.add(metric.id);

    if (!VALID_ROLES.has(metric.role)) {
      throw new CliError(`Metric "${metric.id}" has invalid role "${String(metric.role)}"`);
    }
    if (!VALID_KINDS.has(metric.kind)) {
      throw new CliError(`Metric "${metric.id}" has invalid kind "${String(metric.kind)}"`);
    }
    if (!VALID_DIRECTIONS.has(metric.direction)) {
      throw new CliError(`Metric "${metric.id}" has invalid direction "${String(metric.direction)}"`);
    }
    if (metric.control?.unit && metric.treatment?.unit && metric.control.unit !== metric.treatment.unit) {
      throw new CliError(
        `Mixed metric units for "${metric.id}": control="${metric.control.unit}" vs treatment="${metric.treatment.unit}"`,
      );
    }

    const ctrl = computeArmValue(metric, "control");
    const trt = computeArmValue(metric, "treatment");
    const hasUncertainty = Boolean(
      metric.uncertainty &&
      typeof metric.uncertainty === "object" &&
      Object.keys(metric.uncertainty).length > 0,
    );

    let delta = null;
    let relativeDeltaPct = null;
    let outcome = "incomplete";

    if (ctrl.missing || trt.missing) {
      findings.push({
        code: metric.role === "guardrail" ? "missing_guardrail_data" : "missing_metric_data",
        id: metric.id,
        message: `Metric "${metric.id}" (${metric.role}) has missing or zero-denominator data`,
        severity: "incomplete",
      });
    } else {
      delta = round(trt.value - ctrl.value, 6);
      relativeDeltaPct = ctrl.value !== 0
        ? round(((trt.value - ctrl.value) / Math.abs(ctrl.value)) * 100, 2)
        : null;

      // Positive improvement in the desired direction
      const favorableDelta = metric.direction === "higher_is_better" ? delta : -delta;

      if (metric.role === "guardrail") {
        const tolerance = metric.max_regression_delta ?? 0;
        if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance < 0) {
          throw new CliError(`Guardrail "${metric.id}" max_regression_delta must be >= 0`);
        }
        const regression = -favorableDelta;
        if (regression > tolerance) {
          outcome = "breached";
          findings.push({
            code: "guardrail_breached",
            id: metric.id,
            message: `Guardrail "${metric.id}" regressed by ${round(regression, 6)} (limit: ${tolerance})`,
            severity: "adverse",
          });
        } else {
          outcome = "passed";
        }
      } else {
        const minPractical = metric.min_practical_delta ?? 0;
        if (typeof minPractical !== "number" || !Number.isFinite(minPractical) || minPractical < 0) {
          throw new CliError(`Metric "${metric.id}" min_practical_delta must be >= 0`);
        }
        if (favorableDelta < 0) {
          outcome = "regressed";
          if (metric.role === "primary") {
            findings.push({
              code: "primary_regressed",
              id: metric.id,
              message: `Primary metric "${metric.id}" moved against target direction by ${round(-favorableDelta, 6)}`,
              severity: "adverse",
            });
          }
        } else if (favorableDelta >= minPractical) {
          outcome = "met_threshold";
        } else {
          outcome = "below_threshold";
        }
      }
    }

    results.push({
      control_n: ctrl.n,
      control_value: ctrl.value,
      delta,
      direction: metric.direction,
      id: metric.id,
      kind: metric.kind,
      outcome,
      relative_delta_pct: relativeDeltaPct,
      role: metric.role,
      statistical_confidence: hasUncertainty ? "supplied" : "unassessed",
      treatment_n: trt.n,
      treatment_value: trt.value,
      uncertainty: hasUncertainty ? metric.uncertainty : null,
      unit: typeof metric.unit === "string" ? metric.unit : null,
    });
  }

  results.sort((a, b) => compareStrings(a.id, b.id));
  findings.sort((a, b) => compareStrings(a.code, b.code) || compareStrings(a.id, b.id));

  const guardrails = results.filter((m) => m.role === "guardrail");
  const breachedGuardrails = guardrails.filter((m) => m.outcome === "breached").map((m) => m.id);
  const incompleteGuardrails = guardrails.filter((m) => m.outcome === "incomplete").map((m) => m.id);
  const unassessedConfidenceCount = results.filter((m) => m.statistical_confidence === "unassessed").length;

  const caveats = [];
  if (doc.mode === "observational") {
    caveats.push("Observational mode: deltas are descriptive only and do not support causal uplift claims.");
  }
  if (unassessedConfidenceCount > 0) {
    caveats.push(
      `Statistical confidence is unassessed for ${unassessedConfidenceCount} metric(s); meeting a practical threshold does not prove statistical significance or rollout readiness.`,
    );
  }
  if (guardrails.length === 0) {
    caveats.push("No guardrail metrics were declared.");
  }

  const hasAdverse = findings.some((f) => f.severity === "adverse");
  const hasIncomplete = findings.some((f) => f.severity === "incomplete") || guardrails.length === 0;
  const status = hasAdverse ? "adverse" : hasIncomplete ? "incomplete" : "ok";

  return {
    assignment_unit: doc.assignment_unit.trim(),
    breached_guardrails: breachedGuardrails,
    causal_claim_allowed: doc.mode === "controlled",
    caveats,
    findings,
    guardrails_passed: breachedGuardrails.length === 0 && incompleteGuardrails.length === 0 && guardrails.length > 0,
    incomplete_guardrails: incompleteGuardrails,
    metrics: results,
    mode: doc.mode,
    name: doc.name.trim(),
    population: cVar.population,
    schema_version: 1,
    status,
    tool: "experiment",
  };
}

function renderMarkdown(report) {
  const lines = [`# Experiment outcome report: ${report.name}`, ""];
  lines.push(`- Mode: \`${report.mode}\` (causal claim allowed: \`${report.causal_claim_allowed}\`)`);
  lines.push(`- Population / assignment unit: \`${report.population}\` / \`${report.assignment_unit}\``);
  lines.push(`- Status: \`${report.status}\` (guardrails passed: \`${report.guardrails_passed}\`)`);
  lines.push("", "| Metric | Role | Control | Treatment | Delta | Outcome | Confidence |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const m of report.metrics) {
    lines.push(
      `| \`${m.id}\` | \`${m.role}\` | ${m.control_value ?? "missing"} | ${m.treatment_value ?? "missing"} | ${m.delta ?? "n/a"} | \`${m.outcome}\` | \`${m.statistical_confidence}\` |`,
    );
  }
  if (report.findings.length > 0) {
    lines.push("", "## Findings", "");
    for (const f of report.findings) {
      lines.push(`- [\`${f.code}\`] ${f.message}`);
    }
  }
  if (report.caveats.length > 0) {
    lines.push("", "## Caveats", "");
    for (const c of report.caveats) {
      lines.push(`- ${c}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2));
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }
  const command = positionals[0];
  const filePath = positionals[1];
  if (!filePath) {
    throw new CliError(`${command} requires an experiment JSON file path`);
  }
  if (command !== "validate" && command !== "analyze") {
    throw new CliError(`Unknown subcommand: "${command}"`);
  }
  const report = analyzeExperiment(readJsonFile(filePath, "experiment JSON"));
  renderOutput(report, renderMarkdown, flags);
  return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
