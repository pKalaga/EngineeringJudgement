#!/usr/bin/env node
/**
 * Scoped runner for the synthetic regression lab under examples/regression/.
 * Executes only the fixed built-in behavior test file against baseline and the
 * three fixed synthetic variants; never executes commands from input files.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXIT,
  canonicalJson,
  compareStrings,
  parseCliArgs,
  runCli,
  writeResult,
} from "../../tools/lib/cli.mjs";

const LAB_DIR = path.dirname(fileURLToPath(import.meta.url));
const TEST_FILE = path.join(LAB_DIR, "tests", "behaviors.test.mjs");
const FIXED_VARIANTS = ["double-submit", "leaked-listener", "stale-overwrite"];

const USAGE = `Usage:
  node examples/regression/run-matrix.mjs [--output <file>] [--force]

Runs the fixed synthetic regression lab against baseline and its 3 faulty variants
and emits deterministic results.json compatible with tools/regression.mjs compare-results.
`;

function parseTapFailures(tapOutput) {
  const failures = [];
  for (const line of tapOutput.split(/\r?\n/)) {
    const match = /^not ok \d+ - (.+)$/.exec(line.trim());
    if (match) {
      failures.push(match[1].trim());
    }
  }
  return [...new Set(failures)].sort(compareStrings);
}

function runVariant(fault) {
  const childEnv = { ...process.env, REGRESSION_FAULT: fault };
  delete childEnv.NODE_TEST_CONTEXT;
  const res = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=tap", TEST_FILE],
    {
      encoding: "utf8",
      env: childEnv,
    },
  );
  if (res.error) {
    return { failed_tests: [], status: "infra_error" };
  }
  const failedTests = parseTapFailures(res.stdout || "");
  if (res.status === 0) {
    return { failed_tests: [], status: "pass" };
  }
  if (failedTests.length === 0) {
    return { failed_tests: [], status: "infra_error" };
  }
  return { failed_tests: failedTests, status: "fail" };
}

function main() {
  const { flags } = parseCliArgs(process.argv.slice(2));
  if (flags.help) {
    process.stdout.write(USAGE);
    return EXIT.OK;
  }

  const baseline = runVariant("baseline");
  const runs = FIXED_VARIANTS.map((variantId) => ({
    variant_id: variantId,
    ...runVariant(variantId),
  }));

  const payload = {
    baseline,
    runs,
    schema_version: 1,
  };
  writeResult(canonicalJson(payload), { outputPath: flags.output, force: flags.force });
  return EXIT.OK;
}

runCli(main, USAGE);
