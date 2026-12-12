package graph

import (
	"reflect"
	"testing"
)

func TestComputeDependencyWavesAcyclicAndCyclic(t *testing.T) {
	cycles, waves := ComputeDependencyWaves(
		[]string{"app", "ui", "core"},
		map[string][]string{
			"app":  {"ui"},
			"ui":   {"core"},
			"core": {},
		},
	)
	if len(cycles) != 0 {
		t.Fatalf("expected no cycles, got %v", cycles)
	}
	want := [][]string{{"core"}, {"ui"}, {"app"}}
	got := [][]string{}
	for _, w := range waves {
		got = append(got, w.Members)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("waves = %v, want %v", got, want)
	}

	cycles, waves = ComputeDependencyWaves(
		[]string{"a", "b", "c"},
		map[string][]string{
			"a": {"b"},
			"b": {"a"},
			"c": {"a"},
		},
	)
	if !reflect.DeepEqual(cycles, [][]string{{"a", "b"}}) {
		t.Fatalf("cycles = %v, want [[a b]]", cycles)
	}
	if len(waves) != 2 || !waves[0].ContainsCycle || !reflect.DeepEqual(waves[0].Members, []string{"a", "b"}) {
		t.Fatalf("unexpected cyclic waves: %+v", waves)
	}
	if waves[1].ContainsCycle || !reflect.DeepEqual(waves[1].Members, []string{"c"}) {
		t.Fatalf("unexpected dependent wave: %+v", waves[1])
	}
}
