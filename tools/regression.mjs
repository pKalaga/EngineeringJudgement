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

const VALID_RUN_STATUSES = new Set([
  "pass",
  "fail",
  "infra_error",
  "skipped",
  "not_executed",
]);

const USAGE = `Usage:
  node tools/regression.mjs validate <matrix.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/regression.mjs compare-results --matrix <matrix.json> --results <results.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic regression-strength and fault-variant accounting.
Never counts infra_error or not_executed variants as detected faults.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Analytical finding or incomplete coverage under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

export function validateMatrix(matrix) {
  if (!matrix || typeof matrix !== "object" || Array.isArray(matrix)) {
    throw new CliError("Matrix must be a JSON object");
  }
  if (matrix.schema_version !== 1) {
    throw new CliError("Matrix schema_version must be 1");
  }
  if (!Array.isArray(matrix.behaviors) || matrix.behaviors.length === 0) {
    throw new CliError("Matrix must contain a non-empty behaviors array");
  }
  if (!Array.isArray(matrix.variants) || matrix.variants.length === 0) {
    throw new CliError("Matrix must contain a non-empty variants array");
  }

  const behaviorIds = new Set();
  const behaviors = [];
  for (const item of matrix.behaviors) {
    if (!item || typeof item !== "object") {
      throw new CliError("Each behavior entry must be an object");
    }
    if (typeof item.id !== "string" || !item.id.trim()) {
      throw new CliError("Each behavior must have a non-empty string id");
    }
    if (behaviorIds.has(item.id)) {
      throw new CliError(`Duplicate behavior id: "${item.id}"`);
    }
    if (typeof item.invariant !== "string" || !item.invariant.trim()) {
      throw new CliError(`Behavior "${item.id}" must declare a non-empty invariant`);
    }
    behaviorIds.add(item.id);
    behaviors.push({
      id: item.id,
      invariant: item.invariant,
      seam: typeof item.seam === "string" ? item.seam : null,
    });
  }

  const variantIds = new Set();
  const coveredBehaviors = new Set();
  const variants = [];
  const findings = [];

  for (const item of matrix.variants) {
    if (!item || typeof item !== "object") {
      throw new CliError("Each variant entry must be an object");
    }
    if (typeof item.id !== "string" || !item.id.trim()) {
      throw new CliError("Each variant must have a non-empty string id");
    }
    if (variantIds.has(item.id)) {
      throw new CliError(`Duplicate variant id: "${item.id}"`);
    }
    if (typeof item.behavior_id !== "string" || !behaviorIds.has(item.behavior_id)) {
      throw new CliError(`Variant "${item.id}" references unknown behavior_id "${String(item.behavior_id)}"`);
    }
    if (typeof item.fault !== "string" || !item.fault.trim()) {
      throw new CliError(`Variant "${item.id}" must describe its realistic fault`);
    }
    if (typeof item.expected_failing_test !== "string" || !item.expected_failing_test.trim()) {
      throw new CliError(`Variant "${item.id}" must declare expected_failing_test`);
    }
    variantIds.add(item.id);
    coveredBehaviors.add(item.behavior_id);
    variants.push({
      behavior_id: item.behavior_id,
      expected_failing_test: item.expected_failing_test,
      fault: item.fault,
      id: item.id,
    });
  }

  behaviors.sort((a, b) => compareStrings(a.id, b.id));
  variants.sort((a, b) => compareStrings(a.id, b.id));

  const uncoveredBehaviors = behaviors
    .map((b) => b.id)
    .filter((id) => !coveredBehaviors.has(id));
  for (const id of uncoveredBehaviors) {
    findings.push({
      code: "uncovered_behavior",
      id,
      message: `Behavior "${id}" has no declared faulty variant`,
    });
  }

  const status = uncoveredBehaviors.length > 0 ? "incomplete" : "ok";
  return {
    behavior_count: behaviors.length,
    behaviors,
    findings,
    schema_version: 1,
    status,
    tool: "regression",
    uncovered_behaviors: uncoveredBehaviors,
    variant_count: variants.length,
    variants,
  };
}

export function compareRegressionResults(matrixInput, resultsInput) {
  const validated = validateMatrix(matrixInput);
  if (!resultsInput || typeof resultsInput !== "object" || Array.isArray(resultsInput)) {
    throw new CliError("Results must be a JSON object");
  }
  if (resultsInput.schema_version !== 1) {
    throw new CliError("Results schema_version must be 1");
  }
  if (!resultsInput.baseline || typeof resultsInput.baseline !== "object") {
    throw new CliError("Results must include a baseline object");
  }
  if (!VALID_RUN_STATUSES.has(resultsInput.baseline.status)) {
    throw new CliError(`Invalid baseline status: "${String(resultsInput.baseline.status)}"`);
  }
  if (!Array.isArray(resultsInput.runs)) {
    throw new CliError("Results must include a runs array");
  }

  const variantMap = new Map(validated.variants.map((v) => [v.id, v]));
  const runsByVariant = new Map();

  for (const run of resultsInput.runs) {
    if (!run || typeof run !== "object") {
      throw new CliError("Each run entry must be an object");
    }
    if (typeof run.variant_id !== "string" || !run.variant_id.trim()) {
      throw new CliError("Each run must specify a non-empty string variant_id");
    }
    if (!variantMap.has(run.variant_id)) {
      throw new CliError(`Result references unknown variant_id: "${run.variant_id}"`);
    }
    if (runsByVariant.has(run.variant_id)) {
      throw new CliError(`Duplicate run entry for variant_id: "${run.variant_id}"`);
    }
    if (!VALID_RUN_STATUSES.has(run.status)) {
      throw new CliError(`Invalid status "${String(run.status)}" for variant "${run.variant_id}"`);
    }
    const failedTests = Array.isArray(run.failed_tests)
      ? [...new Set(run.failed_tests.map(String))].sort(compareStrings)
      : [];
    runsByVariant.set(run.variant_id, {
      failed_tests: failedTests,
      status: run.status,
    });
  }

  const baselineHealthy = resultsInput.baseline.status === "pass";
  const baselineFailedTests = Array.isArray(resultsInput.baseline.failed_tests)
    ? [...new Set(resultsInput.baseline.failed_tests.map(String))].sort(compareStrings)
    : [];

  let killedCount = 0;
  let expectedTargetHitCount = 0;
  let survivedCount = 0;
  let infraErrorCount = 0;
  let notExecutedCount = 0;

  const variantReports = [];
  const findings = [...validated.findings];

  if (!baselineHealthy) {
    findings.push({
      code: "invalid_baseline",
      id: "baseline",
      message: `Baseline run status is "${resultsInput.baseline.status}"; fault detection cannot be credited on a failing baseline`,
    });
  }

  for (const variant of validated.variants) {
    const run = runsByVariant.get(variant.id);
    if (!baselineHealthy) {
      variantReports.push({
        behavior_id: variant.behavior_id,
        classification: "invalid_baseline",
        expected_failing_test: variant.expected_failing_test,
        expected_target_hit: null,
        failed_tests: run ? run.failed_tests : [],
        observed_status: run ? run.status : "not_executed",
        variant_id: variant.id,
      });
      continue;
    }

    if (!run || run.status === "skipped" || run.status === "not_executed") {
      notExecutedCount += 1;
      findings.push({
        code: "not_executed",
        id: variant.id,
        message: `Variant "${variant.id}" was not executed and cannot be counted as detected`,
      });
      variantReports.push({
        behavior_id: variant.behavior_id,
        classification: "not_executed",
        expected_failing_test: variant.expected_failing_test,
        expected_target_hit: null,
        failed_tests: [],
        observed_status: run ? run.status : "not_executed",
        variant_id: variant.id,
      });
      continue;
    }

    if (run.status === "infra_error") {
      infraErrorCount += 1;
      findings.push({
        code: "infra_error",
        id: variant.id,
        message: `Variant "${variant.id}" failed with infra_error rather than a test assertion`,
      });
      variantReports.push({
        behavior_id: variant.behavior_id,
        classification: "infra_error",
        expected_failing_test: variant.expected_failing_test,
        expected_target_hit: false,
        failed_tests: run.failed_tests,
        observed_status: run.status,
        variant_id: variant.id,
      });
      continue;
    }

    if (run.status === "pass") {
      survivedCount += 1;
      findings.push({
        code: "survived_fault",
        id: variant.id,
        message: `Tests passed despite fault "${variant.id}" (${variant.fault})`,
      });
      variantReports.push({
        behavior_id: variant.behavior_id,
        classification: "survived",
        expected_failing_test: variant.expected_failing_test,
        expected_target_hit: false,
        failed_tests: run.failed_tests,
        observed_status: run.status,
        variant_id: variant.id,
      });
      continue;
    }

    // run.status === "fail"
    killedCount += 1;
    const expectedTargetHit = run.failed_tests.includes(variant.expected_failing_test);
    if (expectedTargetHit) {
      expectedTargetHitCount += 1;
    } else {
      findings.push({
        code: "incidental_kill",
        id: variant.id,
        message: `Variant "${variant.id}" failed, but expected test "${variant.expected_failing_test}" was not in failed_tests`,
      });
    }
    variantReports.push({
      behavior_id: variant.behavior_id,
      classification: "killed",
      expected_failing_test: variant.expected_failing_test,
      expected_target_hit: expectedTargetHit,
      failed_tests: run.failed_tests,
      observed_status: run.status,
      variant_id: variant.id,
    });
  }

  const executedCount = killedCount + survivedCount;
  const totalVariants = validated.variants.length;

  let status = "ok";
  if (!baselineHealthy || survivedCount > 0 || infraErrorCount > 0) {
    status = "adverse";
  } else if (
    notExecutedCount > 0 ||
    validated.uncovered_behaviors.length > 0 ||
    expectedTargetHitCount < killedCount
  ) {
    status = "incomplete";
  }

  return {
    baseline: {
      failed_tests: baselineFailedTests,
      healthy: baselineHealthy,
      status: resultsInput.baseline.status,
    },
    findings,
    schema_version: 1,
    status,
    summary: {
      detection_rate_executed: baselineHealthy && executedCount > 0
        ? round(killedCount / executedCount, 4)
        : null,
      detection_rate_total: baselineHealthy && totalVariants > 0
        ? round(killedCount / totalVariants, 4)
        : null,
      executed_count: executedCount,
      expected_target_hit_count: expectedTargetHitCount,
      infra_error_count: infraErrorCount,
      killed_count: killedCount,
      not_executed_count: notExecutedCount,
      survived_count: survivedCount,
      total_variants: totalVariants,
    },
    tool: "regression",
    uncovered_behaviors: validated.uncovered_behaviors,
    variants: variantReports,
  };
}

function renderMarkdown(report) {
  const lines = ["# Regression strength report", ""];
  lines.push(`- Status: \`${report.status}\``);
  if (report.summary) {
    const s = report.summary;
    lines.push(`- Baseline: \`${report.baseline.status}\` (healthy: \`${report.baseline.healthy}\`)`);
    lines.push(`- Variants: ${s.killed_count}/${s.total_variants} killed (${s.expected_target_hit_count} hit expected test), ${s.survived_count} survived, ${s.infra_error_count} infra errors, ${s.not_executed_count} not executed`);
    lines.push(`- Detection rate (executed): ${s.detection_rate_executed === null ? "n/a" : s.detection_rate_executed}`);
    lines.push(`- Detection rate (total): ${s.detection_rate_total === null ? "n/a" : s.detection_rate_total}`);
    lines.push("");
    lines.push("| Variant | Behavior | Classification | Expected test hit |");
    lines.push("|---|---|---|---|");
    for (const v of report.variants) {
      lines.push(`| \`${v.variant_id}\` | \`${v.behavior_id}\` | \`${v.classification}\` | ${v.expected_target_hit === null ? "n/a" : v.expected_target_hit} |`);
    }
  } else {
    lines.push(`- Behaviors: ${report.behavior_count}`);
    lines.push(`- Variants: ${report.variant_count}`);
  }
  if (report.findings.length > 0) {
    lines.push("", "## Findings", "");
    for (const finding of report.findings) {
      lines.push(`- [\`${finding.code}\`] ${finding.message}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["matrix", "results"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const command = positionals[0];
  if (command === "validate") {
    const matrixPath = flags.matrix || positionals[1];
    const report = validateMatrix(readJsonFile(matrixPath, "matrix JSON"));
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  if (command === "compare-results") {
    const matrixPath = flags.matrix;
    const resultsPath = flags.results;
    if (!matrixPath || !resultsPath) {
      throw new CliError("compare-results requires --matrix <file> and --results <file>");
    }
    const report = compareRegressionResults(
      readJsonFile(matrixPath, "matrix JSON"),
      readJsonFile(resultsPath, "results JSON"),
    );
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
