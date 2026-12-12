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
import { computeDependencyWaves } from "./lib/graph.mjs";

const VALID_BUCKETS = new Set(["candidate", "committed", "excluded", "option"]);
const ACTIVE_BUCKETS = new Set(["candidate", "committed"]);

const USAGE = `Usage:
  node tools/tradeoffs.mjs validate <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/tradeoffs.mjs analyze <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]
  node tools/tradeoffs.mjs sensitivity <portfolio.json> [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic portfolio capacity, dependency cycle, rank-vs-delivery-sequence,
and user-supplied weight sensitivity calculator. Never invents weights or fills
missing scores with zero.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Over-capacity, dependency cycles, missing dependencies, or missing scores under --strict
  2  Invalid input, schema error, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`;

function validateWeights(weights, label = "weights") {
  if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
    throw new CliError(`${label} must be a JSON object mapping criterion -> positive weight`);
  }
  const keys = Object.keys(weights).sort(compareStrings);
  if (keys.length === 0) {
    throw new CliError(`${label} must contain at least one criterion`);
  }
  let sum = 0;
  const normalized = {};
  for (const key of keys) {
    const val = weights[key];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
      throw new CliError(`${label}["${key}"] must be a non-negative finite number`);
    }
    sum += val;
    normalized[key] = val;
  }
  if (sum <= 0) {
    throw new CliError(`${label} sum must be greater than 0`);
  }
  return { keys, normalized, sum };
}

function scoreOptions(options, weightsInfo) {
  const missingScores = [];
  const scored = options.map((opt) => {
    if (!weightsInfo) {
      return { id: opt.id, weighted_score: null };
    }
    const scores = opt.scores && typeof opt.scores === "object" ? opt.scores : {};
    const missing = weightsInfo.keys.filter(
      (k) => typeof scores[k] !== "number" || !Number.isFinite(scores[k]),
    );
    if (missing.length > 0) {
      if (opt.bucket !== "excluded") {
        missingScores.push({ missing_criteria: missing, option_id: opt.id });
      }
      return { id: opt.id, weighted_score: null };
    }
    let total = 0;
    for (const key of weightsInfo.keys) {
      total += scores[key] * (weightsInfo.normalized[key] / weightsInfo.sum);
    }
    return { id: opt.id, weighted_score: round(total, 4) };
  });
  return { missingScores, scored };
}

export function analyzePortfolio(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new CliError("Portfolio must be a JSON object");
  }
  if (doc.schema_version !== 1) {
    throw new CliError("Portfolio schema_version must be 1");
  }
  if (typeof doc.name !== "string" || !doc.name.trim()) {
    throw new CliError("Portfolio must declare a non-empty string name");
  }
  if (!Array.isArray(doc.options) || doc.options.length === 0) {
    throw new CliError("Portfolio must contain a non-empty options array");
  }
  const capacityLimit = doc.capacity_limit ?? null;
  if (capacityLimit !== null && (typeof capacityLimit !== "number" || !Number.isFinite(capacityLimit) || capacityLimit < 0)) {
    throw new CliError("capacity_limit must be a non-negative finite number when provided");
  }
  const weightsInfo = doc.weights ? validateWeights(doc.weights, "weights") : null;

  const byId = new Map();
  const options = [];
  for (const raw of doc.options) {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id.trim()) {
      throw new CliError("Each option must be an object with a non-empty string id");
    }
    if (byId.has(raw.id)) {
      throw new CliError(`Duplicate option id: "${raw.id}"`);
    }
    const bucket = raw.bucket || "option";
    if (!VALID_BUCKETS.has(bucket)) {
      throw new CliError(`Invalid bucket "${String(bucket)}" for option "${raw.id}"`);
    }
    const capacity = raw.capacity ?? null;
    if (capacity !== null && (typeof capacity !== "number" || !Number.isFinite(capacity) || capacity < 0)) {
      throw new CliError(`Option "${raw.id}" capacity must be a non-negative finite number`);
    }
    const priorityRank = raw.priority_rank ?? null;
    if (priorityRank !== null && (!Number.isInteger(priorityRank) || priorityRank < 1)) {
      throw new CliError(`Option "${raw.id}" priority_rank must be a positive integer`);
    }
    const deps = Array.isArray(raw.depends_on)
      ? [...new Set(raw.depends_on.map(String))].sort(compareStrings)
      : [];
    const opt = {
      bucket,
      capacity,
      depends_on: deps,
      exclusion_reason: typeof raw.exclusion_reason === "string" ? raw.exclusion_reason : null,
      id: raw.id,
      priority_rank: priorityRank,
      scores: raw.scores || null,
      title: typeof raw.title === "string" ? raw.title : raw.id,
    };
    byId.set(opt.id, opt);
    options.push(opt);
  }
  options.sort((a, b) => compareStrings(a.id, b.id));

  const findings = [];
  const allDepMap = new Map();
  for (const opt of options) {
    const localDeps = [];
    for (const dep of opt.depends_on) {
      if (!byId.has(dep)) {
        findings.push({
          code: "missing_dependency",
          id: opt.id,
          message: `Option "${opt.id}" depends on unknown option "${dep}"`,
          severity: "adverse",
        });
      } else {
        localDeps.push(dep);
        if (ACTIVE_BUCKETS.has(opt.bucket) && !ACTIVE_BUCKETS.has(byId.get(dep).bucket)) {
          findings.push({
            code: "depends_on_unselected",
            id: opt.id,
            message: `Active option "${opt.id}" (${opt.bucket}) depends on unselected/excluded option "${dep}" (${byId.get(dep).bucket})`,
            severity: "adverse",
          });
        }
      }
    }
    allDepMap.set(opt.id, localDeps);
  }

  // Capacity accounting over active (committed + candidate) options
  const active = options.filter((o) => ACTIVE_BUCKETS.has(o.bucket));
  const missingCapacityIds = active.filter((o) => o.capacity === null).map((o) => o.id);
  const committedCapacity = round(
    options.filter((o) => o.bucket === "committed" && o.capacity !== null)
      .reduce((acc, o) => acc + o.capacity, 0),
    3,
  );
  const candidateCapacity = round(
    options.filter((o) => o.bucket === "candidate" && o.capacity !== null)
      .reduce((acc, o) => acc + o.capacity, 0),
    3,
  );
  const selectedCapacity = round(committedCapacity + candidateCapacity, 3);
  const remainingCapacity = capacityLimit !== null ? round(capacityLimit - selectedCapacity, 3) : null;
  const overCapacity = capacityLimit !== null && selectedCapacity > capacityLimit;
  if (overCapacity) {
    findings.push({
      code: "over_capacity",
      id: "portfolio",
      message: `Selected capacity (${selectedCapacity}) exceeds capacity_limit (${capacityLimit})`,
      severity: "adverse",
    });
  }
  if (missingCapacityIds.length > 0 && capacityLimit !== null) {
    findings.push({
      code: "missing_capacity",
      id: "portfolio",
      message: `Active option(s) missing capacity estimate: ${missingCapacityIds.join(", ")}`,
      severity: "incomplete",
    });
  }

  // Scoring (only if user supplied weights; never invents weights or substitutes 0)
  const { missingScores, scored } = scoreOptions(options, weightsInfo);
  const scoreMap = new Map(scored.map((s) => [s.id, s.weighted_score]));
  for (const m of missingScores) {
    findings.push({
      code: "missing_score",
      id: m.option_id,
      message: `Option "${m.option_id}" is missing score(s) for: ${m.missing_criteria.join(", ")}`,
      severity: "incomplete",
    });
  }

  // Priority ranking vs dependency-aware delivery sequence over active options
  const activeIds = active.map((o) => o.id);
  const { cycles: allCycles } = computeDependencyWaves(
    options.map((o) => o.id),
    allDepMap,
  );
  const { cycles: activeCycles, waves: deliveryWaves } = computeDependencyWaves(activeIds, allDepMap);

  for (const cycle of allCycles) {
    findings.push({
      code: "dependency_cycle",
      id: cycle.join("->"),
      message: `Dependency cycle detected: ${cycle.join(" <-> ")}`,
      severity: "adverse",
    });
  }

  const priorityOrder = [...active].sort((a, b) => {
    const ar = a.priority_rank ?? Number.POSITIVE_INFINITY;
    const br = b.priority_rank ?? Number.POSITIVE_INFINITY;
    if (ar !== br) return ar - br;
    const as = scoreMap.get(a.id);
    const bs = scoreMap.get(b.id);
    if (as !== null && bs !== null && as !== bs) return bs - as;
    return compareStrings(a.id, b.id);
  });

  const deliverySequence = deliveryWaves.flatMap((w) => {
    // Within each wave, preserve priority order deterministically.
    const pos = new Map(priorityOrder.map((o, idx) => [o.id, idx]));
    return [...w.members].sort((a, b) => (pos.get(a) ?? 0) - (pos.get(b) ?? 0));
  });

  const priorityIndex = new Map(priorityOrder.map((o, idx) => [o.id, idx + 1]));
  const sequenceDivergences = [];
  deliverySequence.forEach((id, idx) => {
    const seqPos = idx + 1;
    const prioPos = priorityIndex.get(id);
    if (seqPos !== prioPos) {
      const blocking = active
        .filter((other) => other.depends_on.includes(id))
        .map((other) => other.id)
        .sort(compareStrings);
      const waitingOn = byId.get(id).depends_on.filter((dep) => activeIds.includes(dep));
      sequenceDivergences.push({
        delivery_position: seqPos,
        id,
        priority_position: prioPos,
        reason: seqPos < prioPos && blocking.length > 0
          ? `Precedes higher-priority dependent(s): ${blocking.join(", ")}`
          : waitingOn.length > 0
            ? `Deferred behind enabling dependency: ${waitingOn.join(", ")}`
            : "Shifted by dependency wave ordering",
      });
    }
  });

  const displaced = options
    .filter((o) => o.bucket === "option" || o.bucket === "excluded")
    .map((o) => ({
      bucket: o.bucket,
      capacity: o.capacity,
      exclusion_reason: o.exclusion_reason,
      id: o.id,
      title: o.title,
      weighted_score: scoreMap.get(o.id),
    }));

  findings.sort((a, b) => compareStrings(a.code, b.code) || compareStrings(a.id, b.id));
  const hasAdverse = findings.some((f) => f.severity === "adverse");
  const hasIncomplete = findings.some((f) => f.severity === "incomplete");
  const status = hasAdverse ? "adverse" : hasIncomplete ? "incomplete" : "ok";

  return {
    active_cycles: activeCycles,
    all_cycles: allCycles,
    capacity: {
      candidate: candidateCapacity,
      committed: committedCapacity,
      limit: capacityLimit,
      missing_capacity_ids: missingCapacityIds,
      over_capacity: overCapacity,
      remaining: remainingCapacity,
      selected_total: selectedCapacity,
      unit: typeof doc.capacity_unit === "string" ? doc.capacity_unit : null,
    },
    delivery_sequence: deliverySequence,
    delivery_waves: deliveryWaves,
    displaced_options: displaced,
    findings,
    missing_scores: missingScores,
    name: doc.name.trim(),
    options: options.map((o) => ({
      bucket: o.bucket,
      capacity: o.capacity,
      depends_on: o.depends_on,
      exclusion_reason: o.exclusion_reason,
      id: o.id,
      priority_rank: o.priority_rank,
      title: o.title,
      weighted_score: scoreMap.get(o.id),
    })),
    priority_order: priorityOrder.map((o) => o.id),
    schema_version: 1,
    scoring_mode: weightsInfo ? "user_weighted" : "qualitative_only",
    sequence_divergences: sequenceDivergences,
    status,
    tool: "tradeoffs",
  };
}

export function analyzeSensitivity(doc) {
  const base = analyzePortfolio(doc);
  if (!doc.weights) {
    throw new CliError("sensitivity requires user-supplied weights in the portfolio input");
  }
  const scenarios = [
    { name: "baseline", weights: doc.weights },
    ...(Array.isArray(doc.weight_scenarios) ? doc.weight_scenarios : []),
  ];

  const scenarioResults = [];
  const rawById = new Map(doc.options.map((o) => [o.id, o]));
  const scoreableOptions = doc.options
    .filter((o) => o.bucket !== "excluded")
    .sort((a, b) => compareStrings(a.id, b.id));

  for (const sc of scenarios) {
    if (!sc || typeof sc !== "object" || typeof sc.name !== "string" || !sc.name.trim()) {
      throw new CliError("Each weight_scenario must have a non-empty string name");
    }
    const w = validateWeights(sc.weights, `weight_scenario "${sc.name}"`);
    const { missingScores, scored } = scoreOptions(scoreableOptions, w);
    const complete = scored.filter((s) => s.weighted_score !== null);
    complete.sort((a, b) =>
      (b.weighted_score !== a.weighted_score
        ? b.weighted_score - a.weighted_score
        : compareStrings(a.id, b.id)),
    );
    scenarioResults.push({
      incomplete_option_ids: missingScores.map((m) => m.option_id).sort(compareStrings),
      name: sc.name.trim(),
      ranking: complete.map((s) => ({
        bucket: rawById.get(s.id).bucket,
        id: s.id,
        weighted_score: s.weighted_score,
      })),
      top_option_id: complete.length > 0 ? complete[0].id : null,
      weights: w.normalized,
    });
  }

  const distinctTops = [...new Set(scenarioResults.map((s) => s.top_option_id).filter(Boolean))].sort(compareStrings);
  const anyIncomplete = scenarioResults.some((s) => s.incomplete_option_ids.length > 0);
  return {
    base_status: base.status,
    distinct_top_options: distinctTops,
    name: base.name,
    note: "Weighted scores inform tradeoffs; they do not automatically choose a winner.",
    rank_sensitive: distinctTops.length > 1,
    scenarios: scenarioResults,
    schema_version: 1,
    status: base.status === "adverse" ? "adverse" : anyIncomplete ? "incomplete" : "ok",
    tool: "tradeoffs",
  };
}

function renderMarkdown(report) {
  const lines = [`# Portfolio tradeoff analysis: ${report.name}`, ""];
  lines.push(`- Status: \`${report.status}\``);
  if (report.capacity) {
    const c = report.capacity;
    const unit = c.unit ? ` ${c.unit}` : "";
    lines.push(`- Scoring mode: \`${report.scoring_mode}\``);
    lines.push(`- Capacity: ${c.selected_total}${unit} selected (committed ${c.committed}, candidate ${c.candidate}) / limit ${c.limit ?? "unset"}`);
    lines.push(`- Priority order: ${report.priority_order.map((id) => `\`${id}\``).join(" > ") || "none"}`);
    lines.push(`- Delivery sequence: ${report.delivery_sequence.map((id) => `\`${id}\``).join(" -> ") || "none"}`);
    if (report.sequence_divergences.length > 0) {
      lines.push("", "## Rank vs delivery-sequence differences", "");
      for (const d of report.sequence_divergences) {
        lines.push(`- \`${d.id}\`: priority #${d.priority_position}, delivery #${d.delivery_position} — ${d.reason}`);
      }
    }
    if (report.displaced_options.length > 0) {
      lines.push("", "## Displaced or excluded options", "");
      for (const o of report.displaced_options) {
        lines.push(`- \`${o.id}\` (\`${o.bucket}\`, capacity ${o.capacity ?? "unset"}): ${o.exclusion_reason || o.title}`);
      }
    }
    if (report.findings.length > 0) {
      lines.push("", "## Findings", "");
      for (const f of report.findings) {
        lines.push(`- [\`${f.code}\`] ${f.message}`);
      }
    }
  } else if (report.scenarios) {
    lines.push(`- Rank sensitive across supplied weightings: \`${report.rank_sensitive}\``);
    lines.push("", "| Scenario | Top option | Ranking |");
    lines.push("|---|---|---|");
    for (const s of report.scenarios) {
      lines.push(`| \`${s.name}\` | \`${s.top_option_id ?? "none"}\` | ${s.ranking.map((r) => `${r.id} (${r.weighted_score})`).join(", ")} |`);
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
    throw new CliError(`${command} requires a portfolio JSON file path`);
  }
  const doc = readJsonFile(filePath, "portfolio JSON");

  if (command === "validate" || command === "analyze") {
    const report = analyzePortfolio(doc);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }
  if (command === "sensitivity") {
    const report = analyzeSensitivity(doc);
    renderOutput(report, renderMarkdown, flags);
    return flags.strict && report.status !== "ok" ? EXIT.FINDING : EXIT.OK;
  }

  throw new CliError(`Unknown subcommand: "${command}"`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(main, USAGE);
}
