"""Deterministic Tarjan Strongly Connected Components and wave ordering."""

from __future__ import annotations

from typing import Any, Iterable, Mapping


def compute_dependency_waves(
    node_ids: Iterable[str],
    dependency_map: Mapping[str, Iterable[str]],
) -> tuple[list[list[str]], list[dict[str, Any]]]:
    """Schedule dependencies before dependents and group cycles atomically."""
    sorted_nodes = sorted(set(node_ids))
    node_set = set(sorted_nodes)
    deps: dict[str, list[str]] = {
        node: sorted({d for d in dependency_map.get(node, ()) if d in node_set})
        for node in sorted_nodes
    }

    index = 0
    indices: dict[str, int] = {}
    lowlink: dict[str, int] = {}
    on_stack: set[str] = set()
    stack: list[str] = []
    components: list[dict[str, Any]] = []

    def strong_connect(v: str) -> None:
        nonlocal index
        indices[v] = index
        lowlink[v] = index
        index += 1
        stack.append(v)
        on_stack.add(v)

        for w in deps[v]:
            if w not in indices:
                strong_connect(w)
                lowlink[v] = min(lowlink[v], lowlink[w])
            elif w in on_stack:
                lowlink[v] = min(lowlink[v], indices[w])

        if lowlink[v] == indices[v]:
            members: list[str] = []
            while True:
                w = stack.pop()
                on_stack.remove(w)
                members.append(w)
                if w == v:
                    break
            members.sort()
            has_self_loop = len(members) == 1 and members[0] in deps[members[0]]
            components.append({
                "contains_cycle": len(members) > 1 or has_self_loop,
                "members": members,
            })

    for node in sorted_nodes:
        if node not in indices:
            strong_connect(node)

    node_to_comp: dict[str, int] = {}
    for idx, comp in enumerate(components):
        for member in comp["members"]:
            node_to_comp[member] = idx

    comp_deps: list[list[int]] = []
    for idx, comp in enumerate(components):
        upstream = sorted({
            node_to_comp[dep]
            for member in comp["members"]
            for dep in deps[member]
            if node_to_comp[dep] != idx
        })
        comp_deps.append(upstream)

    wave_num = [0] * len(components)

    def resolve_wave(idx: int) -> int:
        if wave_num[idx] != 0:
            return wave_num[idx]
        upstream = comp_deps[idx]
        val = 1 if not upstream else 1 + max(resolve_wave(u) for u in upstream)
        wave_num[idx] = val
        return val

    for idx in range(len(components)):
        resolve_wave(idx)

    grouped: dict[int, list[dict[str, Any]]] = {}
    for idx, comp in enumerate(components):
        grouped.setdefault(wave_num[idx], []).append(comp)

    waves: list[dict[str, Any]] = []
    for wave in sorted(grouped):
        entries = sorted(grouped[wave], key=lambda c: c["members"][0])
        waves.append({
            "contains_cycle": any(c["contains_cycle"] for c in entries),
            "groups": [
                {"contains_cycle": c["contains_cycle"], "members": c["members"]}
                for c in entries
            ],
            "members": [m for c in entries for m in c["members"]],
            "wave": wave,
        })

    cycles = sorted(
        (c["members"] for c in components if c["contains_cycle"]),
        key=lambda m: m[0],
    )
    return cycles, waves
