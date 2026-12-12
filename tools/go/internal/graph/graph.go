package graph

import "sort"

type Group struct {
	ContainsCycle bool     `json:"contains_cycle"`
	Members       []string `json:"members"`
}

type Wave struct {
	ContainsCycle bool     `json:"contains_cycle"`
	Groups        []Group  `json:"groups"`
	Members       []string `json:"members"`
	Wave          int      `json:"wave"`
}

// ComputeDependencyWaves computes deterministic Tarjan SCCs and schedules
// dependencies in earlier waves than their dependents.
func ComputeDependencyWaves(nodeIDs []string, dependencyMap map[string][]string) ([][]string, []Wave) {
	nodeSet := map[string]bool{}
	sortedNodes := make([]string, 0, len(nodeIDs))
	for _, id := range nodeIDs {
		if !nodeSet[id] {
			nodeSet[id] = true
			sortedNodes = append(sortedNodes, id)
		}
	}
	sort.Strings(sortedNodes)

	deps := make(map[string][]string, len(sortedNodes))
	for _, id := range sortedNodes {
		seen := map[string]bool{}
		list := []string{}
		for _, dep := range dependencyMap[id] {
			if nodeSet[dep] && !seen[dep] {
				seen[dep] = true
				list = append(list, dep)
			}
		}
		sort.Strings(list)
		deps[id] = list
	}

	index := 0
	indices := map[string]int{}
	lowlink := map[string]int{}
	onStack := map[string]bool{}
	stack := []string{}
	components := []Group{}

	var strongConnect func(v string)
	strongConnect = func(v string) {
		indices[v] = index
		lowlink[v] = index
		index++
		stack = append(stack, v)
		onStack[v] = true

		for _, w := range deps[v] {
			if _, ok := indices[w]; !ok {
				strongConnect(w)
				if lowlink[w] < lowlink[v] {
					lowlink[v] = lowlink[w]
				}
			} else if onStack[w] {
				if indices[w] < lowlink[v] {
					lowlink[v] = indices[w]
				}
			}
		}

		if lowlink[v] == indices[v] {
			members := []string{}
			for {
				w := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				onStack[w] = false
				members = append(members, w)
				if w == v {
					break
				}
			}
			sort.Strings(members)
			hasSelfLoop := false
			if len(members) == 1 {
				for _, d := range deps[members[0]] {
					if d == members[0] {
						hasSelfLoop = true
						break
					}
				}
			}
			components = append(components, Group{
				ContainsCycle: len(members) > 1 || hasSelfLoop,
				Members:       members,
			})
		}
	}

	for _, id := range sortedNodes {
		if _, ok := indices[id]; !ok {
			strongConnect(id)
		}
	}

	nodeToComp := map[string]int{}
	for idx, comp := range components {
		for _, m := range comp.Members {
			nodeToComp[m] = idx
		}
	}

	compDeps := make([][]int, len(components))
	for idx, comp := range components {
		seen := map[int]bool{}
		up := []int{}
		for _, m := range comp.Members {
			for _, dep := range deps[m] {
				dc := nodeToComp[dep]
				if dc != idx && !seen[dc] {
					seen[dc] = true
					up = append(up, dc)
				}
			}
		}
		sort.Ints(up)
		compDeps[idx] = up
	}

	waveNum := make([]int, len(components))
	var resolveWave func(idx int) int
	resolveWave = func(idx int) int {
		if waveNum[idx] != 0 {
			return waveNum[idx]
		}
		up := compDeps[idx]
		if len(up) == 0 {
			waveNum[idx] = 1
			return 1
		}
		maxUp := 0
		for _, u := range up {
			if w := resolveWave(u); w > maxUp {
				maxUp = w
			}
		}
		waveNum[idx] = 1 + maxUp
		return waveNum[idx]
	}
	for i := range components {
		resolveWave(i)
	}

	grouped := map[int][]Group{}
	waveKeys := []int{}
	for idx, comp := range components {
		w := waveNum[idx]
		if _, ok := grouped[w]; !ok {
			waveKeys = append(waveKeys, w)
		}
		grouped[w] = append(grouped[w], comp)
	}
	sort.Ints(waveKeys)

	waves := make([]Wave, 0, len(waveKeys))
	for _, w := range waveKeys {
		entries := grouped[w]
		sort.Slice(entries, func(i, j int) bool {
			return entries[i].Members[0] < entries[j].Members[0]
		})
		members := []string{}
		hasCycle := false
		for _, c := range entries {
			if c.ContainsCycle {
				hasCycle = true
			}
			members = append(members, c.Members...)
		}
		waves = append(waves, Wave{
			ContainsCycle: hasCycle,
			Groups:        entries,
			Members:       members,
			Wave:          w,
		})
	}

	cycles := [][]string{}
	for _, comp := range components {
		if comp.ContainsCycle {
			cycles = append(cycles, comp.Members)
		}
	}
	sort.Slice(cycles, func(i, j int) bool {
		return cycles[i][0] < cycles[j][0]
	})
	return cycles, waves
}
