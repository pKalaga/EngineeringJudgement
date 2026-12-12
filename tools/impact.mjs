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
import { computeDependencyWaves } from "./lib/graph.mjs";

const EDGE_FIELDS = [
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "devDependencies",
];

const USAGE = `Usage:
  node tools/impact.mjs validate (--manifests-dir <dir> | --graph <file>) [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/impact.mjs affected (--manifests-dir <dir> | --graph <file>) --changed <pkg1,pkg2> [--new-version <pkg=ver>] [--cochanges <file>] [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/impact.mjs waves (--manifests-dir <dir> | --graph <file>) [--changed <pkg1,pkg2>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic change-impact, reverse-reachability, Tarjan SCC wave ordering,
and declared semver compatibility analysis. Keeps co-change hints separate from
manifest dependency edges and marks unsupported range syntax as unknown.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Cycles, incompatible ranges, or unresolved constraints under --strict
  2  Invalid input, missing packages, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(version) {
  if (typeof version !== "string") return null;
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    if (i >= a.prerelease.length) return -1;
    if (i >= b.prerelease.length) return 1;
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return compareStrings(x, y);
    }
  }
  return 0;
}

function evalSimpleComparator(ver, token) {
  if (token === "*" || token === "x" || token === "X") {
    return ver.prerelease.length === 0 ? true : null;
  }
  const wildcard = /^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(x|X|\*))?$/.exec(token);
  if (wildcard && (wildcard[2] === undefined || wildcard[2] === "x" || wildcard[2] === "X" || wildcard[2] === "*" || wildcard[3] === "x" || wildcard[3] === "X" || wildcard[3] === "*")) {
    if (ver.prerelease.length > 0) return null;
    const maj = Number(wildcard[1]);
    if (wildcard[2] === undefined || wildcard[2] === "x" || wildcard[2] === "X" || wildcard[2] === "*") {
      return ver.major === maj;
    }
    return ver.major === maj && ver.minor === Number(wildcard[2]);
  }

  const m = /^(\^|~|>=|<=|>|<|=)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(token);
  if (!m) return null;
  const op = m[1] || "=";
  const target = {
    major: Number(m[2]),
    minor: Number(m[3]),
    patch: Number(m[4]),
    prerelease: m[5] ? m[5].split(".") : [],
  };

  if (ver.prerelease.length > 0) {
    const sameTuple =
      ver.major === target.major &&
      ver.minor === target.minor &&
      ver.patch === target.patch;
    if (!sameTuple || target.prerelease.length === 0) {
      return false;
    }
  }

  const cmp = compareSemver(ver, target);
  if (op === "=") return cmp === 0;
  if (op === ">") return cmp > 0;
  if (op === ">=") return cmp >= 0;
  if (op === "<") return cmp < 0;
  if (op === "<=") return cmp <= 0;
  if (op === "~") {
    const upper = { major: target.major, minor: target.minor + 1, patch: 0, prerelease: [] };
    return cmp >= 0 && compareSemver(ver, upper) < 0;
  }
  if (op === "^") {
    let upper;
    if (target.major > 0) {
      upper = { major: target.major + 1, minor: 0, patch: 0, prerelease: [] };
    } else if (target.minor > 0) {
      upper = { major: 0, minor: target.minor + 1, patch: 0, prerelease: [] };
    } else {
      upper = { major: 0, minor: 0, patch: target.patch + 1, prerelease: [] };
    }
    return cmp >= 0 && compareSemver(ver, upper) < 0;
  }
  return null;
}

export function checkSemverCompatibility(range, version) {
  const parsedVersion = parseSemver(version);
  if (!parsedVersion) {
    return { compatibility: "unknown", reason: `Target version "${String(version)}" is not valid semver` };
  }
  if (typeof range !== "string" || !range.trim()) {
    return { compatibility: "unknown", reason: "Declared range is empty" };
  }
  const trimmed = range.trim();
  if (/^(workspace:|file:|link:|portal:|git\+|https?:|npm:|catalog:)/i.test(trimmed)) {
    return { compatibility: "unknown", reason: `Non-semver protocol range "${trimmed}" cannot be evaluated statically` };
  }

  const orBranches = trimmed.split("||").map((b) => b.trim());
  let anyUnknown = false;
  for (const branch of orBranches) {
    if (!branch) return { compatibility: "unknown", reason: `Malformed range "${trimmed}"` };
    if (/\s+-\s+/.test(branch)) {
      return { compatibility: "unknown", reason: `Hyphen range "${trimmed}" is not supported by built-in evaluator` };
    }
    const comparators = branch.split(/\s+/).filter(Boolean);
    let branchResult = true;
    for (const comp of comparators) {
      const ok = evalSimpleComparator(parsedVersion, comp);
      if (ok === null) {
        anyUnknown = true;
        branchResult = null;
        break;
      }
      if (!ok) {
        branchResult = false;
        break;
      }
    }
    if (branchResult === true) {
      return { compatibility: "compatible", reason: `Version ${version} satisfies "${trimmed}"` };
    }
  }

  if (anyUnknown) {
    return { compatibility: "unknown", reason: `Unsupported range syntax "${trimmed}"` };
  }
  return { compatibility: "incompatible", reason: `Version ${version} does not satisfy "${trimmed}"` };
}

function collectManifestFiles(rootDir) {
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new CliError(`Manifest directory does not exist: "${rootDir}"`);
  }
  const files = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => compareStrings(a.name, b.name));
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name === "package.json") {
        files.push(full);
      }
    }
  }
  walk(rootDir);
  if (files.length === 0) {
    throw new CliError(`No package.json files found under "${rootDir}"`);
  }
  return files;
}

export function loadWorkspace({ manifestsDir, graphDoc }) {
  const rawPackages = [];
  if (manifestsDir) {
    const base = path.resolve(manifestsDir);
    for (const file of collectManifestFiles(base)) {
      const pkg = readJsonFile(file, "package.json");
      if (typeof pkg.name !== "string" || !pkg.name.trim()) {
        throw new CliError(`Manifest "${path.relative(base, file)}" is missing a package name`);
      }
      rawPackages.push({
        ...pkg,
        manifest_path: path.relative(base, file).split(path.sep).join("/"),
      });
    }
  } else if (graphDoc) {
    if (!graphDoc || typeof graphDoc !== "object" || graphDoc.schema_version !== 1 || !Array.isArray(graphDoc.packages)) {
      throw new CliError("Graph input must be a JSON object with schema_version: 1 and a packages array");
    }
    for (const pkg of graphDoc.packages) {
      if (!pkg || typeof pkg !== "object" || typeof pkg.name !== "string" || !pkg.name.trim()) {
        throw new CliError("Each package in graph input must declare a non-empty name");
      }
      rawPackages.push({ ...pkg, manifest_path: pkg.manifest_path || null });
    }
  } else {
    throw new CliError("Specify either --manifests-dir <dir> or --graph <file>");
  }

  const packages = new Map();
  for (const pkg of rawPackages) {
    if (packages.has(pkg.name)) {
      throw new CliError(`Duplicate local package name: "${pkg.name}"`);
    }
    packages.set(pkg.name, {
      manifest_path: pkg.manifest_path,
      name: pkg.name,
      version: typeof pkg.version === "string" ? pkg.version : null,
      raw: pkg,
    });
  }

  const localNames = new Set(packages.keys());
  const localEdges = [];
  const externalBoundaries = new Set();
  const depsByPkg = new Map([...localNames].map((n) => [n, new Set()]));
  const reverseEdges = new Map([...localNames].map((n) => [n, []]));

  for (const name of [...localNames].sort(compareStrings)) {
    const pkg = packages.get(name).raw;
    for (const field of EDGE_FIELDS) {
      const table = pkg[field];
      if (!table || typeof table !== "object" || Array.isArray(table)) continue;
      for (const target of Object.keys(table).sort(compareStrings)) {
        const range = String(table[target]);
        if (localNames.has(target)) {
          const edge = { from: name, range, to: target, type: field };
          localEdges.push(edge);
          depsByPkg.get(name).add(target);
          reverseEdges.get(target).push(edge);
        } else {
          externalBoundaries.add(target);
        }
      }
    }
  }

  return {
    depsByPkg,
    externalBoundaries: [...externalBoundaries].sort(compareStrings),
    localEdges,
    packages,
    reverseEdges,
  };
}

function parseListArg(values) {
  return [...new Set(
    values
      .flatMap((v) => String(v).split(","))
      .map((s) => s.trim())
      .filter(Boolean),
  )].sort(compareStrings);
}

function parseNewVersions(values) {
  const map = new Map();
  for (const entry of parseListArg(values)) {
    const idx = entry.indexOf("=");
    if (idx <= 0 || idx === entry.length - 1) {
      throw new CliError(`Invalid --new-version "${entry}"; expected format <package>=<semver>`);
    }
    const pkg = entry.slice(0, idx).trim();
    const ver = entry.slice(idx + 1).trim();
    map.set(pkg, ver);
  }
  return map;
}

function loadCochanges(cochangesDoc, changedSet) {
  if (!cochangesDoc) return [];
  const rawList = Array.isArray(cochangesDoc)
    ? cochangesDoc
    : Array.isArray(cochangesDoc.hints)
      ? cochangesDoc.hints
      : null;
  if (!rawList) {
    throw new CliError("Co-change file must be a JSON array or an object with a hints array");
  }
  const relevant = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object" || typeof item.source !== "string" || typeof item.target !== "string") {
      throw new CliError("Each co-change hint must specify string source and target");
    }
    if (changedSet.has(item.source) || changedSet.has(item.target)) {
      relevant.push({
        note: "Contextual co-change signal only; not a manifest dependency edge.",
        reason: typeof item.reason === "string" ? item.reason : "",
        source: item.source,
        target: item.target,
      });
    }
  }
  return relevant.sort((a, b) =>
    compareStrings(a.source, b.source) || compareStrings(a.target, b.target),
  );
}

export function validateWorkspace(workspace) {
  const names = [...workspace.packages.keys()].sort(compareStrings);
  const { cycles } = computeDependencyWaves(names, workspace.depsByPkg);
  const status = cycles.length > 0 ? "adverse" : "ok";
  return {
    cycles,
    external_boundaries: workspace.externalBoundaries,
    local_edge_count: workspace.localEdges.length,
    local_package_count: names.length,
    packages: names.map((n) => ({
      manifest_path: workspace.packages.get(n).manifest_path,
      name: n,
      version: workspace.packages.get(n).version,
    })),
    schema_version: 1,
    status,
    tool: "impact",
  };
}

export function analyzeAffected(workspace, changedPackages, newVersions = new Map(), cochangesDoc = null) {
  if (changedPackages.length === 0) {
    throw new CliError("affected requires at least one package via --changed");
  }
  for (const pkg of changedPackages) {
    if (!workspace.packages.has(pkg)) {
      throw new CliError(`Changed package "${pkg}" was not found in local workspace`);
    }
  }
  const changedSet = new Set(changedPackages);

  // BFS reverse reachability from changed packages to discover shortest impact paths.
  const distance = new Map();
  const pathsTo = new Map();
  const queue = [];

  for (const pkg of changedPackages) {
    distance.set(pkg, 0);
    pathsTo.set(pkg, [[pkg]]);
    queue.push(pkg);
  }

  while (queue.length > 0) {
    const current = queue.shift();
    const d = distance.get(current);
    const incoming = [...(workspace.reverseEdges.get(current) || [])].sort(
      (a, b) => compareStrings(a.from, b.from) || compareStrings(a.type, b.type),
    );
    for (const edge of incoming) {
      const consumer = edge.from;
      const nextDist = d + 1;
      const existingPaths = pathsTo.get(current).map(
        (suffix) => [`${consumer} --${edge.type}--> ${suffix[0]}`, ...suffix.slice(1)],
      );
      if (!distance.has(consumer)) {
        distance.set(consumer, nextDist);
        pathsTo.set(consumer, existingPaths);
        queue.push(consumer);
      } else if (distance.get(consumer) === nextDist) {
        pathsTo.get(consumer).push(...existingPaths);
      }
    }
  }

  const affectedNames = [...distance.keys()]
    .filter((name) => !changedSet.has(name))
    .sort(compareStrings);

  const affectedConsumers = affectedNames.map((name) => {
    const directEdges = workspace.localEdges.filter(
      (e) => e.from === name && changedSet.has(e.to),
    );
    const paths = [...new Set(pathsTo.get(name).map((p) => p.join(" ")))]
      .sort(compareStrings);
    return {
      direct: directEdges.length > 0,
      distance: distance.get(name),
      edge_types: [...new Set(directEdges.map((e) => e.type))].sort(compareStrings),
      manifest_path: workspace.packages.get(name).manifest_path,
      name,
      paths,
    };
  });

  // Compatibility checks on direct edges pointing into changed packages.
  const compatibility = [];
  for (const edge of workspace.localEdges) {
    if (!changedSet.has(edge.to)) continue;
    const targetVersion = newVersions.get(edge.to) || workspace.packages.get(edge.to).version;
    const check = targetVersion
      ? checkSemverCompatibility(edge.range, targetVersion)
      : { compatibility: "unknown", reason: `Target package "${edge.to}" has no declared version` };
    compatibility.push({
      compatibility: check.compatibility,
      consumer: edge.from,
      declared_range: edge.range,
      edge_type: edge.type,
      reason: check.reason,
      target: edge.to,
      target_version: targetVersion,
    });
  }
  compatibility.sort((a, b) =>
    compareStrings(a.consumer, b.consumer) ||
    compareStrings(a.target, b.target) ||
    compareStrings(a.edge_type, b.edge_type),
  );

  const closure = [...new Set([...changedPackages, ...affectedNames])].sort(compareStrings);
  const { cycles, waves } = computeDependencyWaves(closure, workspace.depsByPkg);
  const cochangeHints = loadCochanges(cochangesDoc, changedSet);

  const verificationQuestions = [];
  const peerConsumers = compatibility.filter((c) => c.edge_type === "peerDependencies");
  if (peerConsumers.length > 0) {
    verificationQuestions.push(
      `Peer dependency edges exist (${peerConsumers.map((c) => `${c.consumer}->${c.target}`).join(", ")}): verify host peer satisfaction and single-runtime-instance invariants.`,
    );
  }
  if (cycles.length > 0) {
    verificationQuestions.push(
      `Affected subgraph contains ${cycles.length} dependency cycle(s): verify whether cyclic packages must be released and rolled back atomically.`,
    );
  }
  if (workspace.externalBoundaries.length > 0) {
    verificationQuestions.push(
      `Workspace references ${workspace.externalBoundaries.length} external/unresolved package(s); reachability covers local manifests only and does not prove absence of downstream breakage outside this graph.`,
    );
  }

  const incompatibleCount = compatibility.filter((c) => c.compatibility === "incompatible").length;
  const unknownCount = compatibility.filter((c) => c.compatibility === "unknown").length;

  let status = "ok";
  if (incompatibleCount > 0 || cycles.length > 0) {
    status = "adverse";
  } else if (unknownCount > 0) {
    status = "incomplete";
  }

  return {
    affected_consumers: affectedConsumers,
    changed_packages: changedPackages,
    cochange_hints: cochangeHints,
    compatibility,
    cycles,
    external_boundaries: workspace.externalBoundaries,
    schema_version: 1,
    status,
    summary: {
      affected_consumer_count: affectedConsumers.length,
      cochange_hint_count: cochangeHints.length,
      cycle_count: cycles.length,
      incompatible_range_count: incompatibleCount,
      unknown_range_count: unknownCount,
    },
    tool: "impact",
    verification_questions: verificationQuestions,
    waves,
  };
}

export function analyzeWaves(workspace, changedPackages = []) {
  let scopeNodes;
  if (changedPackages.length > 0) {
    const affected = analyzeAffected(workspace, changedPackages);
    scopeNodes = [...new Set([
      ...changedPackages,
      ...affected.affected_consumers.map((c) => c.name),
    ])].sort(compareStrings);
  } else {
    scopeNodes = [...workspace.packages.keys()].sort(compareStrings);
  }
  const { cycles, waves } = computeDependencyWaves(scopeNodes, workspace.depsByPkg);
  return {
    cycles,
    external_boundaries: workspace.externalBoundaries,
    package_count: scopeNodes.length,
    schema_version: 1,
    scope: changedPackages.length > 0 ? "affected_closure" : "workspace",
    status: cycles.length > 0 ? "adverse" : "ok",
    tool: "impact",
    waves,
  };
}

function renderMarkdown(report) {
  const lines = ["# Change-impact report", ""];
  lines.push(`- Status: \`${report.status}\``);
  if (report.changed_packages) {
    lines.push(`- Changed packages: ${report.changed_packages.map((p) => `\`${p}\``).join(", ")}`);
    lines.push(`- Affected local consumers: ${report.summary.affected_consumer_count}`);
    lines.push(`- Incompatible ranges: ${report.summary.incompatible_range_count} (unknown: ${report.summary.unknown_range_count})`);
    lines.push(`- Cycles in affected subgraph: ${report.summary.cycle_count}`);
    if (report.affected_consumers.length > 0) {
      lines.push("", "## Affected consumers", "");
      lines.push("| Consumer | Direct | Distance | Impact paths |");
      lines.push("|---|---|---|---|");
      for (const c of report.affected_consumers) {
        lines.push(`| \`${c.name}\` | \`${c.direct}\` | ${c.distance} | ${c.paths.map((p) => `\`${p}\``).join("; ")} |`);
      }
    }
    if (report.compatibility.length > 0) {
      lines.push("", "## Declared compatibility checks", "");
      lines.push("| Consumer | Edge | Declared range | Target version | Compatibility |");
      lines.push("|---|---|---|---|---|");
      for (const c of report.compatibility) {
        lines.push(`| \`${c.consumer}\` | \`${c.edge_type}\` | \`${c.declared_range}\` | \`${c.target_version ?? "none"}\` | \`${c.compatibility}\` |`);
      }
    }
    if (report.cochange_hints.length > 0) {
      lines.push("", "## Contextual co-change hints (not dependency edges)", "");
      for (const h of report.cochange_hints) {
        lines.push(`- \`${h.source}\` <-> \`${h.target}\`: ${h.reason} (${h.note})`);
      }
    }
  }
  if (report.waves) {
    lines.push("", "## Migration waves", "");
    for (const w of report.waves) {
      lines.push(`- Wave ${w.wave}${w.contains_cycle ? " (contains cycle)" : ""}: ${w.members.map((m) => `\`${m}\``).join(", ")}`);
    }
  }
  if (report.cycles && report.cycles.length > 0) {
    lines.push("", "## Dependency cycles", "");
    for (const cycle of report.cycles) {
      lines.push(`- ${cycle.map((m) => `\`${m}\``).join(" <-> ")}`);
    }
  }
  if (report.external_boundaries && report.external_boundaries.length > 0) {
    lines.push("", "## External / unresolved boundaries", "");
    lines.push(`- ${report.external_boundaries.map((e) => `\`${e}\``).join(", ")}`);
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const { flags, positionals } = parseCliArgs(process.argv.slice(2), {
    valueFlags: ["cochanges", "graph", "manifests-dir"],
    multiFlags: ["changed", "new-version"],
  });
  if (flags.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return flags.help ? EXIT.OK : EXIT.INVALID;
  }

  const command = positionals[0];
  const graphDoc = flags.graph ? readJsonFile(flags.graph, "graph JSON") : null;
  const workspace = loadWorkspace({
    graphDoc,
    manifestsDir: flags["manifests-dir"],
  });

  if (command === "validate") {
    const report = validateWorkspace(workspace);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  if (command === "affected") {
    const changed = parseListArg(flags.changed);
    const newVersions = parseNewVersions(flags["new-version"]);
    const cochangesDoc = flags.cochanges ? readJsonFile(flags.cochanges, "co-changes JSON") : null;
    const report = analyzeAffected(workspace, changed, newVersions, cochangesDoc);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  if (command === "waves") {
    const changed = parseListArg(flags.changed);
    const report = analyzeWaves(workspace, changed);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
