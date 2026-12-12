import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOLS_DIR = path.join(ROOT, "tools");

const TOOL_SPECS = [
  {
    name: "casebook.mjs",
    sampleArgs: ["index", path.join(ROOT, "examples", "casebook", "cases")],
  },
  {
    name: "experiment.mjs",
    sampleArgs: ["analyze", path.join(ROOT, "examples", "experiment", "faster-search-higher-errors.json")],
  },
  {
    name: "impact.mjs",
    sampleArgs: ["waves", "--manifests-dir", path.join(ROOT, "examples", "impact", "packages")],
  },
  {
    name: "prose-lint.mjs",
    sampleArgs: ["check", path.join(ROOT, "examples", "prose-lint", "draft-with-friction.md")],
  },
  {
    name: "regression.mjs",
    sampleArgs: ["validate", path.join(ROOT, "examples", "regression", "matrix.json")],
  },
  {
    name: "spec-states.mjs",
    sampleArgs: ["validate", path.join(ROOT, "examples", "spec-states", "filtered-list-bulk-archive.json")],
  },
  {
    name: "timeline.mjs",
    sampleArgs: ["timeline", path.join(ROOT, "examples", "timeline", "stale-response.jsonl")],
  },
  {
    name: "trace.mjs",
    sampleArgs: [
      "analyze",
      path.join(ROOT, "examples", "trace", "filter-list-before.json"),
      "--scenario",
      path.join(ROOT, "examples", "trace", "scenario.json"),
    ],
  },
  {
    name: "tradeoffs.mjs",
    sampleArgs: ["analyze", path.join(ROOT, "examples", "tradeoffs", "roadmap-options.json")],
  },
];

function runTool(name, args) {
  return spawnSync(process.execPath, [path.join(TOOLS_DIR, name), ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

test("every top-level tool under tools/ is covered by TOOL_SPECS and uses zero external or shell-exec imports", () => {
  const discovered = fs.readdirSync(TOOLS_DIR)
    .filter((f) => f.endsWith(".mjs"))
    .sort();
  assert.deepEqual(discovered, TOOL_SPECS.map((s) => s.name).sort());

  const allToolFiles = [
    ...discovered.map((f) => path.join(TOOLS_DIR, f)),
    ...fs.readdirSync(path.join(TOOLS_DIR, "lib"))
      .filter((f) => f.endsWith(".mjs"))
      .map((f) => path.join(TOOLS_DIR, "lib", f)),
  ];

  const importRe = /^\s*import\s+[\s\S]*?from\s+["']([^"']+)["'];?/gm;
  for (const file of allToolFiles) {
    const src = fs.readFileSync(file, "utf8");
    let match;
    while ((match = importRe.exec(src)) !== null) {
      const spec = match[1];
      assert.ok(
        spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../"),
        `External dependency "${spec}" forbidden in ${path.relative(ROOT, file)}`,
      );
      assert.notEqual(
        spec,
        "node:child_process",
        `Core deterministic tool ${path.relative(ROOT, file)} must not shell out via child_process`,
      );
    }
  }
});

test("every CLI implements --help (exit 0), rejects unknown flags (exit 2), produces byte-identical JSON, and enforces --output overwrite protection (exit 3)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ej-contract-"));
  try {
    for (const spec of TOOL_SPECS) {
      const help = runTool(spec.name, ["--help"]);
      assert.equal(help.status, 0, `${spec.name} --help failed: ${help.stderr}`);
      assert.match(help.stdout, /Exit codes:/, `${spec.name} --help must document exit codes`);

      const badFlag = runTool(spec.name, ["--definitely-not-a-flag"]);
      assert.equal(badFlag.status, 2, `${spec.name} must exit 2 on unknown flags`);

      const first = runTool(spec.name, spec.sampleArgs);
      const second = runTool(spec.name, spec.sampleArgs);
      assert.equal(first.status, 0, `${spec.name} sample failed: ${first.stderr}`);
      assert.equal(first.stdout, second.stdout, `${spec.name} output was not byte-identical across runs`);
      assert.doesNotThrow(() => JSON.parse(first.stdout), `${spec.name} default output must be valid JSON`);

      const outFile = path.join(dir, `${spec.name}.out.json`);
      assert.equal(runTool(spec.name, [...spec.sampleArgs, "--output", outFile]).status, 0);
      assert.equal(runTool(spec.name, [...spec.sampleArgs, "--output", outFile]).status, 3);
      assert.equal(runTool(spec.name, [...spec.sampleArgs, "--output", outFile, "--force"]).status, 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("baseline skill, README, and catalog stay aligned with all deterministic tools and skill frontmatter", () => {
  const baseline = fs.readFileSync(path.join(ROOT, "skills", "engineering-judgement", "SKILL.md"), "utf8");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  for (const spec of TOOL_SPECS) {
    assert.ok(
      baseline.includes(`tools/${spec.name}`),
      `skills/engineering-judgement/SKILL.md must route to tools/${spec.name}`,
    );
    assert.ok(
      readme.includes(`tools/${spec.name}`),
      `README.md must link to tools/${spec.name}`,
    );
  }

  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "catalog.json"), "utf8"));
  for (const entry of catalog.entries) {
    const content = fs.readFileSync(path.join(ROOT, entry.path), "utf8");
    const fm = /^---\n([\s\S]*?)\n---/.exec(content);
    assert.ok(fm, `${entry.path} must contain YAML frontmatter`);
    assert.match(fm[1], /^name:\s*\S+/m, `${entry.path} frontmatter must declare name`);
    assert.match(fm[1], /^description:\s*\S+/m, `${entry.path} frontmatter must declare description`);
  }
});
