import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  analyzeAffected,
  analyzeWaves,
  checkSemverCompatibility,
  loadWorkspace,
} from "../tools/impact.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOL = path.join(ROOT, "tools", "impact.mjs");
const SAMPLE_DIR = path.join(ROOT, "examples", "impact", "packages");
const COCHANGES = path.join(ROOT, "examples", "impact", "cochanges.json");

function runTool(args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: ROOT, encoding: "utf8" });
}

test("affected computes reverse reachability, explanatory paths, semver incompatibility, SCC cycles, and separates co-change hints", () => {
  const res = runTool([
    "affected",
    "--manifests-dir",
    SAMPLE_DIR,
    "--changed",
    "@demo/core",
    "--new-version",
    "@demo/core=2.0.0",
    "--cochanges",
    COCHANGES,
  ]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);

  assert.equal(report.status, "adverse");
  assert.deepEqual(
    report.affected_consumers.map((c) => c.name),
    ["@demo/app-shell", "@demo/legacy-a", "@demo/legacy-b", "@demo/list-view", "@demo/ui-primitives"],
  );
  assert.deepEqual(report.external_boundaries, ["external-runtime"]);
  assert.deepEqual(report.cycles, [["@demo/legacy-a", "@demo/legacy-b"]]);

  // Direct consumer ranges (^1.x) must be flagged incompatible with 2.0.0.
  assert.equal(report.summary.incompatible_range_count, 3);
  assert.ok(report.compatibility.every((c) => c.compatibility === "incompatible"));

  // Co-change hint stays strictly separate from manifest dependency edges.
  const appShell = report.affected_consumers.find((c) => c.name === "@demo/app-shell");
  assert.equal(appShell.direct, false);
  assert.equal(appShell.distance, 2);
  assert.equal(report.cochange_hints.length, 1);
  assert.match(report.cochange_hints[0].note, /not a manifest dependency edge/);

  // Waves schedule core before consumers and group legacy-a/legacy-b atomically.
  assert.deepEqual(report.waves[0].members, ["@demo/core"]);
  const cyclicWave = report.waves.find((w) => w.contains_cycle);
  assert.ok(cyclicWave);
  assert.deepEqual(cyclicWave.groups.find((g) => g.contains_cycle).members, [
    "@demo/legacy-a",
    "@demo/legacy-b",
  ]);
});

test("unknown protocol ranges (workspace:*) are classified unknown, never guessed", () => {
  const ws = loadWorkspace({ manifestsDir: SAMPLE_DIR });
  const report = analyzeAffected(ws, ["@demo/list-view"], new Map([["@demo/list-view", "2.0.0"]]));
  assert.equal(report.status, "incomplete");
  assert.equal(report.compatibility.length, 1);
  assert.equal(report.compatibility[0].compatibility, "unknown");
  assert.match(report.compatibility[0].reason, /workspace:\*/);
});

test("semver range evaluator handles caret, tilde, comparators, OR branches, and rejects unsupported syntax cleanly", () => {
  assert.equal(checkSemverCompatibility("^1.2.0", "1.9.3").compatibility, "compatible");
  assert.equal(checkSemverCompatibility("^1.2.0", "2.0.0").compatibility, "incompatible");
  assert.equal(checkSemverCompatibility("^0.2.3", "0.2.9").compatibility, "compatible");
  assert.equal(checkSemverCompatibility("^0.2.3", "0.3.0").compatibility, "incompatible");
  assert.equal(checkSemverCompatibility("~1.2.3", "1.2.9").compatibility, "compatible");
  assert.equal(checkSemverCompatibility("~1.2.3", "1.3.0").compatibility, "incompatible");
  assert.equal(checkSemverCompatibility("^1.0.0 || ^2.0.0", "2.1.0").compatibility, "compatible");
  assert.equal(checkSemverCompatibility("1.0.0 - 2.0.0", "1.5.0").compatibility, "unknown");
});

test("acyclic graph produces clean ordered waves and deterministic markdown", () => {
  const ws = loadWorkspace({
    graphDoc: {
      schema_version: 1,
      packages: [
        { name: "app", version: "1.0.0", dependencies: { ui: "^1.0.0" } },
        { name: "ui", version: "1.0.0", dependencies: { core: "^1.0.0" } },
        { name: "core", version: "1.0.0" },
      ],
    },
  });
  const waves = analyzeWaves(ws);
  assert.equal(waves.status, "ok");
  assert.deepEqual(waves.cycles, []);
  assert.deepEqual(
    waves.waves.map((w) => w.members),
    [["core"], ["ui"], ["app"]],
  );

  const md = runTool(["waves", "--manifests-dir", SAMPLE_DIR, "--format", "markdown"]);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /# Change-impact report/);
  assert.match(md.stdout, /contains cycle/);

  const strict = runTool(["validate", "--manifests-dir", SAMPLE_DIR, "--strict"]);
  assert.equal(strict.status, 1);

  const bad = runTool(["affected", "--manifests-dir", SAMPLE_DIR, "--changed", "@demo/nonexistent"]);
  assert.equal(bad.status, 2);
});
