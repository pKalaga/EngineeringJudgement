import { compareStrings } from "./cli.mjs";

/**
 * Deterministic Tarjan Strongly Connected Components and condensation wave ordering.
 * dependencyMap maps nodeId -> iterable of local nodeIds that nodeId depends on.
 * Dependencies are scheduled in earlier waves than their dependents.
 */
export function computeDependencyWaves(nodeIds, dependencyMap) {
  const sortedNodes = [...new Set(nodeIds)].sort(compareStrings);
  const nodeSet = new Set(sortedNodes);
  const deps = new Map();
  for (const id of sortedNodes) {
    const localDeps = [...new Set(dependencyMap.get(id) || [])]
      .filter((dep) => nodeSet.has(dep))
      .sort(compareStrings);
    deps.set(id, localDeps);
  }

  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const components = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of deps.get(v)) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const members = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        members.push(w);
        if (w === v) break;
      }
      members.sort(compareStrings);
      const hasSelfLoop = members.length === 1 && deps.get(members[0]).includes(members[0]);
      components.push({
        members,
        contains_cycle: members.length > 1 || hasSelfLoop,
      });
    }
  }

  for (const id of sortedNodes) {
    if (!indices.has(id)) {
      strongConnect(id);
    }
  }

  const nodeToComp = new Map();
  components.forEach((comp, idx) => {
    for (const member of comp.members) {
      nodeToComp.set(member, idx);
    }
  });

  const compDeps = components.map((comp, idx) => {
    const set = new Set();
    for (const member of comp.members) {
      for (const dep of deps.get(member)) {
        const depComp = nodeToComp.get(dep);
        if (depComp !== idx) {
          set.add(depComp);
        }
      }
    }
    return [...set].sort((a, b) => a - b);
  });

  const waveNumber = new Array(components.length).fill(0);
  function resolveWave(idx) {
    if (waveNumber[idx] !== 0) return waveNumber[idx];
    const upstream = compDeps[idx];
    const value = upstream.length === 0
      ? 1
      : 1 + Math.max(...upstream.map(resolveWave));
    waveNumber[idx] = value;
    return value;
  }

  for (let i = 0; i < components.length; i++) {
    resolveWave(i);
  }

  const grouped = new Map();
  components.forEach((comp, idx) => {
    const wave = waveNumber[idx];
    if (!grouped.has(wave)) grouped.set(wave, []);
    grouped.get(wave).push(comp);
  });

  const waves = [...grouped.keys()]
    .sort((a, b) => a - b)
    .map((wave) => {
      const entries = grouped.get(wave).sort((a, b) => compareStrings(a.members[0], b.members[0]));
      return {
        wave,
        contains_cycle: entries.some((c) => c.contains_cycle),
        groups: entries.map((c) => ({
          contains_cycle: c.contains_cycle,
          members: c.members,
        })),
        members: entries.flatMap((c) => c.members),
      };
    });

  const cycles = components
    .filter((c) => c.contains_cycle)
    .map((c) => c.members)
    .sort((a, b) => compareStrings(a[0], b[0]));

  return { cycles, waves };
}
