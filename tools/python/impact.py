#!/usr/bin/env python3
"""Deterministic change-impact, reverse-reachability, Tarjan SCC wave, and semver CLI."""

from __future__ import annotations

from collections import deque
from pathlib import Path
import re
import sys
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.python.lib.cli import (
    CliError,
    EXIT_FINDING,
    EXIT_INVALID,
    EXIT_OK,
    parse_cli_args,
    read_json_file,
    render_output,
    run_cli,
)
from tools.python.lib.graph import compute_dependency_waves

EDGE_FIELDS = (
    "dependencies",
    "peerDependencies",
    "optionalDependencies",
    "devDependencies",
)

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")
WILDCARD_RE = re.compile(r"^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(x|X|\*))?$")
COMPARATOR_RE = re.compile(r"^(\^|~|>=|<=|>|<|=)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")
PROTOCOL_RE = re.compile(r"^(?:workspace:|file:|link:|portal:|git\+|https?:|npm:|catalog:)", re.I)

USAGE = """Usage:
  python3 tools/python/impact.py validate (--manifests-dir <dir> | --graph <file>) [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/impact.py affected (--manifests-dir <dir> | --graph <file>) --changed <pkg1,pkg2> [--new-version <pkg=ver>] [--cochanges <file>] [--format json|markdown] [--output <file>] [--force] [--strict]
  python3 tools/python/impact.py waves (--manifests-dir <dir> | --graph <file>) [--changed <pkg1,pkg2>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic change-impact, reverse-reachability, Tarjan SCC wave ordering,
and declared semver compatibility analysis. Keeps co-change hints separate from
manifest dependency edges and marks unsupported range syntax as unknown.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Cycles, incompatible ranges, or unresolved constraints under --strict
  2  Invalid input, missing packages, or CLI usage error
  3  Refused to overwrite existing --output file without --force
"""


def parse_semver(version: Any) -> tuple[int, int, int, tuple[str, ...]] | None:
    if not isinstance(version, str):
        return None
    m = SEMVER_RE.match(version.strip())
    if not m:
        return None
    pre = tuple(m.group(4).split(".")) if m.group(4) else ()
    return int(m.group(1)), int(m.group(2)), int(m.group(3)), pre


def _cmp_semver(
    a: tuple[int, int, int, tuple[str, ...]],
    b: tuple[int, int, int, tuple[str, ...]],
) -> int:
    for x, y in zip(a[:3], b[:3]):
        if x != y:
            return -1 if x < y else 1
    pa, pb = a[3], b[3]
    if not pa and not pb:
        return 0
    if not pa:
        return 1
    if not pb:
        return -1
    for i in range(max(len(pa), len(pb))):
        if i >= len(pa):
            return -1
        if i >= len(pb):
            return 1
        x, y = pa[i], pb[i]
        xn, yn = x.isdigit(), y.isdigit()
        if xn and yn:
            if int(x) != int(y):
                return -1 if int(x) < int(y) else 1
        elif xn != yn:
            return -1 if xn else 1
        elif x != y:
            return -1 if x < y else 1
    return 0


def _eval_comparator(ver: tuple[int, int, int, tuple[str, ...]], token: str) -> bool | None:
    if token in ("*", "x", "X"):
        return True if not ver[3] else None
    wm = WILDCARD_RE.match(token)
    if wm and (wm.group(2) in (None, "x", "X", "*") or wm.group(3) in ("x", "X", "*")):
        if ver[3]:
            return None
        maj = int(wm.group(1))
        if wm.group(2) in (None, "x", "X", "*"):
            return ver[0] == maj
        return ver[0] == maj and ver[1] == int(wm.group(2))

    cm = COMPARATOR_RE.match(token)
    if not cm:
        return None
    op = cm.group(1) or "="
    target = (
        int(cm.group(2)),
        int(cm.group(3)),
        int(cm.group(4)),
        tuple(cm.group(5).split(".")) if cm.group(5) else (),
    )
    if ver[3]:
        if ver[:3] != target[:3] or not target[3]:
            return False

    cmp_val = _cmp_semver(ver, target)
    if op == "=":
        return cmp_val == 0
    if op == ">":
        return cmp_val > 0
    if op == ">=":
        return cmp_val >= 0
    if op == "<":
        return cmp_val < 0
    if op == "<=":
        return cmp_val <= 0
    if op == "~":
        upper = (target[0], target[1] + 1, 0, ())
        return cmp_val >= 0 and _cmp_semver(ver, upper) < 0
    if op == "^":
        if target[0] > 0:
            upper = (target[0] + 1, 0, 0, ())
        elif target[1] > 0:
            upper = (0, target[1] + 1, 0, ())
        else:
            upper = (0, 0, target[2] + 1, ())
        return cmp_val >= 0 and _cmp_semver(ver, upper) < 0
    return None


def check_semver_compatibility(range_str: Any, version: Any) -> dict[str, str]:
    parsed = parse_semver(version)
    if not parsed:
        return {"compatibility": "unknown", "reason": f'Target version "{version}" is not valid semver'}
    if not isinstance(range_str, str) or not range_str.strip():
        return {"compatibility": "unknown", "reason": "Declared range is empty"}
    trimmed = range_str.strip()
    if PROTOCOL_RE.match(trimmed):
        return {
            "compatibility": "unknown",
            "reason": f'Non-semver protocol range "{trimmed}" cannot be evaluated statically',
        }

    any_unknown = False
    for branch in (b.strip() for b in trimmed.split("||")):
        if not branch:
            return {"compatibility": "unknown", "reason": f'Malformed range "{trimmed}"'}
        if re.search(r"\s+-\s+", branch):
            return {
                "compatibility": "unknown",
                "reason": f'Hyphen range "{trimmed}" is not supported by built-in evaluator',
            }
        branch_ok: bool | None = True
        for comp in branch.split():
            res = _eval_comparator(parsed, comp)
            if res is None:
                any_unknown = True
                branch_ok = None
                break
            if not res:
                branch_ok = False
                break
        if branch_ok is True:
            return {"compatibility": "compatible", "reason": f'Version {version} satisfies "{trimmed}"'}

    if any_unknown:
        return {"compatibility": "unknown", "reason": f'Unsupported range syntax "{trimmed}"'}
    return {"compatibility": "incompatible", "reason": f'Version {version} does not satisfy "{trimmed}"'}


def _collect_manifest_files(root_dir: Path) -> list[Path]:
    if not root_dir.exists() or not root_dir.is_dir():
        raise CliError(f'Manifest directory does not exist: "{root_dir}"')
    files: list[Path] = []

    def walk(directory: Path) -> None:
        for entry in sorted(directory.iterdir(), key=lambda p: p.name):
            if entry.name in ("node_modules", ".git"):
                continue
            if entry.is_dir():
                walk(entry)
            elif entry.is_file() and entry.name == "package.json":
                files.append(entry)

    walk(root_dir)
    if not files:
        raise CliError(f'No package.json files found under "{root_dir}"')
    return files


def load_workspace(
    *,
    manifests_dir: str | None = None,
    graph_doc: Any = None,
) -> dict[str, Any]:
    raw_packages: list[dict[str, Any]] = []
    if manifests_dir:
        base = Path(manifests_dir).resolve()
        for file_path in _collect_manifest_files(base):
            pkg = read_json_file(str(file_path), "package.json")
            if not isinstance(pkg, dict) or not isinstance(pkg.get("name"), str) or not pkg["name"].strip():
                raise CliError(f'Manifest "{file_path.relative_to(base).as_posix()}" is missing a package name')
            raw_packages.append({**pkg, "manifest_path": file_path.relative_to(base).as_posix()})
    elif graph_doc is not None:
        if not isinstance(graph_doc, dict) or graph_doc.get("schema_version") != 1 or not isinstance(graph_doc.get("packages"), list):
            raise CliError("Graph input must be a JSON object with schema_version: 1 and a packages array")
        for pkg in graph_doc["packages"]:
            if not isinstance(pkg, dict) or not isinstance(pkg.get("name"), str) or not pkg["name"].strip():
                raise CliError("Each package in graph input must declare a non-empty name")
            raw_packages.append({**pkg, "manifest_path": pkg.get("manifest_path")})
    else:
        raise CliError("Specify either --manifests-dir <dir> or --graph <file>")

    packages: dict[str, dict[str, Any]] = {}
    for pkg in raw_packages:
        name = pkg["name"]
        if name in packages:
            raise CliError(f'Duplicate local package name: "{name}"')
        packages[name] = {
            "manifest_path": pkg.get("manifest_path"),
            "name": name,
            "raw": pkg,
            "version": pkg["version"] if isinstance(pkg.get("version"), str) else None,
        }

    local_names = set(packages)
    local_edges: list[dict[str, str]] = []
    external_boundaries: set[str] = set()
    deps_by_pkg: dict[str, set[str]] = {n: set() for n in local_names}
    reverse_edges: dict[str, list[dict[str, str]]] = {n: [] for n in local_names}

    for name in sorted(local_names):
        raw = packages[name]["raw"]
        for field in EDGE_FIELDS:
            table = raw.get(field)
            if not isinstance(table, dict):
                continue
            for target in sorted(table):
                rng = str(table[target])
                if target in local_names:
                    edge = {"from": name, "range": rng, "to": target, "type": field}
                    local_edges.append(edge)
                    deps_by_pkg[name].add(target)
                    reverse_edges[target].append(edge)
                else:
                    external_boundaries.add(target)

    return {
        "deps_by_pkg": deps_by_pkg,
        "external_boundaries": sorted(external_boundaries),
        "local_edges": local_edges,
        "packages": packages,
        "reverse_edges": reverse_edges,
    }


def _parse_list_arg(values: list[str]) -> list[str]:
    items = {s.strip() for v in values for s in str(v).split(",") if s.strip()}
    return sorted(items)


def _parse_new_versions(values: list[str]) -> dict[str, str]:
    result: dict[str, str] = {}
    for entry in _parse_list_arg(values):
        if "=" not in entry:
            raise CliError(f'Invalid --new-version "{entry}"; expected format <package>=<semver>')
        pkg, ver = entry.split("=", 1)
        if not pkg.strip() or not ver.strip():
            raise CliError(f'Invalid --new-version "{entry}"; expected format <package>=<semver>')
        result[pkg.strip()] = ver.strip()
    return result


def _load_cochanges(cochanges_doc: Any, changed_set: set[str]) -> list[dict[str, str]]:
    if cochanges_doc is None:
        return []
    if isinstance(cochanges_doc, list):
        raw_list = cochanges_doc
    elif isinstance(cochanges_doc, dict) and isinstance(cochanges_doc.get("hints"), list):
        raw_list = cochanges_doc["hints"]
    else:
        raise CliError("Co-change file must be a JSON array or an object with a hints array")
    relevant: list[dict[str, str]] = []
    for item in raw_list:
        if not isinstance(item, dict) or not isinstance(item.get("source"), str) or not isinstance(item.get("target"), str):
            raise CliError("Each co-change hint must specify string source and target")
        if item["source"] in changed_set or item["target"] in changed_set:
            relevant.append({
                "note": "Contextual co-change signal only; not a manifest dependency edge.",
                "reason": item["reason"] if isinstance(item.get("reason"), str) else "",
                "source": item["source"],
                "target": item["target"],
            })
    relevant.sort(key=lambda h: (h["source"], h["target"]))
    return relevant


def validate_workspace(workspace: dict[str, Any]) -> dict[str, Any]:
    names = sorted(workspace["packages"])
    cycles, _ = compute_dependency_waves(names, workspace["deps_by_pkg"])
    return {
        "cycles": cycles,
        "external_boundaries": workspace["external_boundaries"],
        "local_edge_count": len(workspace["local_edges"]),
        "local_package_count": len(names),
        "packages": [
            {
                "manifest_path": workspace["packages"][n]["manifest_path"],
                "name": n,
                "version": workspace["packages"][n]["version"],
            }
            for n in names
        ],
        "schema_version": 1,
        "status": "adverse" if cycles else "ok",
        "tool": "impact",
    }


def analyze_affected(
    workspace: dict[str, Any],
    changed_packages: list[str],
    new_versions: dict[str, str] | None = None,
    cochanges_doc: Any = None,
) -> dict[str, Any]:
    if not changed_packages:
        raise CliError("affected requires at least one package via --changed")
    changed_sorted = sorted(set(changed_packages))
    for pkg in changed_sorted:
        if pkg not in workspace["packages"]:
            raise CliError(f'Changed package "{pkg}" was not found in local workspace')
    changed_set = set(changed_sorted)
    new_vers = new_versions or {}

    distance: dict[str, int] = {pkg: 0 for pkg in changed_sorted}
    paths_to: dict[str, list[list[str]]] = {pkg: [[pkg]] for pkg in changed_sorted}
    queue: deque[str] = deque(changed_sorted)

    while queue:
        current = queue.popleft()
        dist = distance[current]
        incoming = sorted(
            workspace["reverse_edges"].get(current, []),
            key=lambda e: (e["from"], e["type"]),
        )
        for edge in incoming:
            consumer = edge["from"]
            next_dist = dist + 1
            extended = [
                [f'{consumer} --{edge["type"]}--> {suffix[0]}', *suffix[1:]]
                for suffix in paths_to[current]
            ]
            if consumer not in distance:
                distance[consumer] = next_dist
                paths_to[consumer] = extended
                queue.append(consumer)
            elif distance[consumer] == next_dist:
                paths_to[consumer].extend(extended)

    affected_names = sorted(n for n in distance if n not in changed_set)
    affected_consumers: list[dict[str, Any]] = []
    for name in affected_names:
        direct_edges = [
            e for e in workspace["local_edges"] if e["from"] == name and e["to"] in changed_set
        ]
        paths = sorted({" ".join(p) for p in paths_to[name]})
        affected_consumers.append({
            "direct": bool(direct_edges),
            "distance": distance[name],
            "edge_types": sorted({e["type"] for e in direct_edges}),
            "manifest_path": workspace["packages"][name]["manifest_path"],
            "name": name,
            "paths": paths,
        })

    compatibility: list[dict[str, Any]] = []
    for edge in workspace["local_edges"]:
        if edge["to"] not in changed_set:
            continue
        target_ver = new_vers.get(edge["to"]) or workspace["packages"][edge["to"]]["version"]
        check = (
            check_semver_compatibility(edge["range"], target_ver)
            if target_ver
            else {"compatibility": "unknown", "reason": f'Target package "{edge["to"]}" has no declared version'}
        )
        compatibility.append({
            "compatibility": check["compatibility"],
            "consumer": edge["from"],
            "declared_range": edge["range"],
            "edge_type": edge["type"],
            "reason": check["reason"],
            "target": edge["to"],
            "target_version": target_ver,
        })
    compatibility.sort(key=lambda c: (c["consumer"], c["target"], c["edge_type"]))

    closure = sorted(changed_set | set(affected_names))
    cycles, waves = compute_dependency_waves(closure, workspace["deps_by_pkg"])
    cochange_hints = _load_cochanges(cochanges_doc, changed_set)

    questions: list[str] = []
    peer_consumers = [c for c in compatibility if c["edge_type"] == "peerDependencies"]
    if peer_consumers:
        pairs = ", ".join(f'{c["consumer"]}->{c["target"]}' for c in peer_consumers)
        questions.append(
            f"Peer dependency edges exist ({pairs}): verify host peer satisfaction and single-runtime-instance invariants."
        )
    if cycles:
        questions.append(
            f"Affected subgraph contains {len(cycles)} dependency cycle(s): verify whether cyclic packages must be released and rolled back atomically."
        )
    if workspace["external_boundaries"]:
        questions.append(
            f'Workspace references {len(workspace["external_boundaries"])} external/unresolved package(s); '
            "reachability covers local manifests only and does not prove absence of downstream breakage outside this graph."
        )

    incompatible_count = sum(1 for c in compatibility if c["compatibility"] == "incompatible")
    unknown_count = sum(1 for c in compatibility if c["compatibility"] == "unknown")
    if incompatible_count > 0 or cycles:
        status = "adverse"
    elif unknown_count > 0:
        status = "incomplete"
    else:
        status = "ok"

    return {
        "affected_consumers": affected_consumers,
        "changed_packages": changed_sorted,
        "cochange_hints": cochange_hints,
        "compatibility": compatibility,
        "cycles": cycles,
        "external_boundaries": workspace["external_boundaries"],
        "schema_version": 1,
        "status": status,
        "summary": {
            "affected_consumer_count": len(affected_consumers),
            "cochange_hint_count": len(cochange_hints),
            "cycle_count": len(cycles),
            "incompatible_range_count": incompatible_count,
            "unknown_range_count": unknown_count,
        },
        "tool": "impact",
        "verification_questions": questions,
        "waves": waves,
    }


def analyze_waves(workspace: dict[str, Any], changed_packages: list[str] | None = None) -> dict[str, Any]:
    changed = changed_packages or []
    if changed:
        aff = analyze_affected(workspace, changed)
        scope_nodes = sorted(set(changed) | {c["name"] for c in aff["affected_consumers"]})
        scope = "affected_closure"
    else:
        scope_nodes = sorted(workspace["packages"])
        scope = "workspace"
    cycles, waves = compute_dependency_waves(scope_nodes, workspace["deps_by_pkg"])
    return {
        "cycles": cycles,
        "external_boundaries": workspace["external_boundaries"],
        "package_count": len(scope_nodes),
        "schema_version": 1,
        "scope": scope,
        "status": "adverse" if cycles else "ok",
        "tool": "impact",
        "waves": waves,
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines = ["# Change-impact report", "", f'- Status: `{report["status"]}`']
    if "changed_packages" in report:
        s = report["summary"]
        lines.append(f'- Changed packages: {", ".join(f"`{p}`" for p in report["changed_packages"])}')
        lines.append(f'- Affected local consumers: {s["affected_consumer_count"]}')
        lines.append(
            f'- Incompatible ranges: {s["incompatible_range_count"]} (unknown: {s["unknown_range_count"]})'
        )
        lines.append(f'- Cycles in affected subgraph: {s["cycle_count"]}')
        if report["affected_consumers"]:
            lines.extend(["", "## Affected consumers", "", "| Consumer | Direct | Distance | Impact paths |", "|---|---|---|---|"])
            for c in report["affected_consumers"]:
                paths = "; ".join(f"`{p}`" for p in c["paths"])
                lines.append(f'| `{c["name"]}` | `{str(c["direct"]).lower()}` | {c["distance"]} | {paths} |')
        if report["compatibility"]:
            lines.extend([
                "",
                "## Declared compatibility checks",
                "",
                "| Consumer | Edge | Declared range | Target version | Compatibility |",
                "|---|---|---|---|---|",
            ])
            for c in report["compatibility"]:
                lines.append(
                    f'| `{c["consumer"]}` | `{c["edge_type"]}` | `{c["declared_range"]}` '
                    f'| `{c["target_version"] or "none"}` | `{c["compatibility"]}` |'
                )
        if report["cochange_hints"]:
            lines.extend(["", "## Contextual co-change hints (not dependency edges)", ""])
            for h in report["cochange_hints"]:
                lines.append(f'- `{h["source"]}` <-> `{h["target"]}`: {h["reason"]} ({h["note"]})')
    if "waves" in report:
        lines.extend(["", "## Migration waves", ""])
        for w in report["waves"]:
            tag = " (contains cycle)" if w["contains_cycle"] else ""
            members = ", ".join(f"`{m}`" for m in w["members"])
            lines.append(f'- Wave {w["wave"]}{tag}: {members}')
    if report.get("cycles"):
        lines.extend(["", "## Dependency cycles", ""])
        for cycle in report["cycles"]:
            lines.append("- " + " <-> ".join(f"`{m}`" for m in cycle))
    if report.get("external_boundaries"):
        lines.extend(["", "## External / unresolved boundaries", ""])
        lines.append("- " + ", ".join(f"`{e}`" for e in report["external_boundaries"]))
    return "\n".join(lines) + "\n"


def main() -> int:
    flags, positionals = parse_cli_args(
        sys.argv[1:],
        value_flags=("cochanges", "graph", "manifests-dir"),
        multi_flags=("changed", "new-version"),
    )
    if flags["help"] or not positionals:
        sys.stdout.write(USAGE)
        return EXIT_OK if flags["help"] else EXIT_INVALID

    command = positionals[0]
    graph_doc = read_json_file(flags["graph"], "graph JSON") if flags.get("graph") else None
    workspace = load_workspace(manifests_dir=flags.get("manifests-dir"), graph_doc=graph_doc)

    if command == "validate":
        report = validate_workspace(workspace)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    if command == "affected":
        changed = _parse_list_arg(flags["changed"])
        new_versions = _parse_new_versions(flags["new-version"])
        cochanges = read_json_file(flags["cochanges"], "co-changes JSON") if flags.get("cochanges") else None
        report = analyze_affected(workspace, changed, new_versions, cochanges)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    if command == "waves":
        changed = _parse_list_arg(flags["changed"])
        report = analyze_waves(workspace, changed)
        render_output(report, render_markdown, flags)
        return EXIT_FINDING if flags["strict"] and report["status"] != "ok" else EXIT_OK

    raise CliError(f'Unknown subcommand: "{command}"')


if __name__ == "__main__":
    run_cli(main, USAGE)
