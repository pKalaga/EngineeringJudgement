package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/graph"
)

const usage = `Usage:
  go run ./tools/go/cmd/impact validate (--manifests-dir <dir> | --graph <file>) [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/impact affected (--manifests-dir <dir> | --graph <file>) --changed <pkg1,pkg2> [--new-version <pkg=ver>] [--cochanges <file>] [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/impact waves (--manifests-dir <dir> | --graph <file>) [--changed <pkg1,pkg2>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic change-impact, reverse-reachability, Tarjan SCC wave ordering,
and declared semver compatibility analysis. Keeps co-change hints separate from
manifest dependency edges and marks unsupported range syntax as unknown.

Exit codes:
  0  Completed cleanly (check JSON status: ok | incomplete | adverse)
  1  Cycles, incompatible ranges, or unresolved constraints under --strict
  2  Invalid input, missing packages, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

var (
	edgeFields   = []string{"dependencies", "peerDependencies", "optionalDependencies", "devDependencies"}
	semverRe     = regexp.MustCompile(`^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$`)
	wildcardRe   = regexp.MustCompile(`^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(x|X|\*))?$`)
	comparatorRe = regexp.MustCompile(`^(\^|~|>=|<=|>|<|=)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$`)
	protocolRe   = regexp.MustCompile(`(?i)^(?:workspace:|file:|link:|portal:|git\+|https?:|npm:|catalog:)`)
	hyphenRe     = regexp.MustCompile(`\s+-\s+`)
	digitsRe     = regexp.MustCompile(`^\d+$`)
)

type semver struct {
	major, minor, patch int
	pre                 []string
}

func parseSemver(v string) (*semver, bool) {
	m := semverRe.FindStringSubmatch(strings.TrimSpace(v))
	if m == nil {
		return nil, false
	}
	maj, _ := strconv.Atoi(m[1])
	min, _ := strconv.Atoi(m[2])
	pat, _ := strconv.Atoi(m[3])
	var pre []string
	if m[4] != "" {
		pre = strings.Split(m[4], ".")
	}
	return &semver{major: maj, minor: min, patch: pat, pre: pre}, true
}

func cmpSemver(a, b semver) int {
	if a.major != b.major {
		if a.major < b.major {
			return -1
		}
		return 1
	}
	if a.minor != b.minor {
		if a.minor < b.minor {
			return -1
		}
		return 1
	}
	if a.patch != b.patch {
		if a.patch < b.patch {
			return -1
		}
		return 1
	}
	if len(a.pre) == 0 && len(b.pre) == 0 {
		return 0
	}
	if len(a.pre) == 0 {
		return 1
	}
	if len(b.pre) == 0 {
		return -1
	}
	n := len(a.pre)
	if len(b.pre) > n {
		n = len(b.pre)
	}
	for i := 0; i < n; i++ {
		if i >= len(a.pre) {
			return -1
		}
		if i >= len(b.pre) {
			return 1
		}
		x, y := a.pre[i], b.pre[i]
		xn, yn := digitsRe.MatchString(x), digitsRe.MatchString(y)
		if xn && yn {
			xi, _ := strconv.Atoi(x)
			yi, _ := strconv.Atoi(y)
			if xi != yi {
				if xi < yi {
					return -1
				}
				return 1
			}
		} else if xn != yn {
			if xn {
				return -1
			}
			return 1
		} else if x != y {
			if x < y {
				return -1
			}
			return 1
		}
	}
	return 0
}

func evalComparator(v semver, tok string) (bool, bool) {
	if tok == "*" || tok == "x" || tok == "X" {
		if len(v.pre) > 0 {
			return false, false
		}
		return true, true
	}
	if wm := wildcardRe.FindStringSubmatch(tok); wm != nil {
		if wm[2] == "" || wm[2] == "x" || wm[2] == "X" || wm[2] == "*" || wm[3] == "x" || wm[3] == "X" || wm[3] == "*" {
			if len(v.pre) > 0 {
				return false, false
			}
			maj, _ := strconv.Atoi(wm[1])
			if wm[2] == "" || wm[2] == "x" || wm[2] == "X" || wm[2] == "*" {
				return v.major == maj, true
			}
			min, _ := strconv.Atoi(wm[2])
			return v.major == maj && v.minor == min, true
		}
	}
	cm := comparatorRe.FindStringSubmatch(tok)
	if cm == nil {
		return false, false
	}
	op := cm[1]
	if op == "" {
		op = "="
	}
	maj, _ := strconv.Atoi(cm[2])
	min, _ := strconv.Atoi(cm[3])
	pat, _ := strconv.Atoi(cm[4])
	var pre []string
	if cm[5] != "" {
		pre = strings.Split(cm[5], ".")
	}
	target := semver{major: maj, minor: min, patch: pat, pre: pre}
	if len(v.pre) > 0 {
		if v.major != target.major || v.minor != target.minor || v.patch != target.patch || len(target.pre) == 0 {
			return false, true
		}
	}
	c := cmpSemver(v, target)
	switch op {
	case "=":
		return c == 0, true
	case ">":
		return c > 0, true
	case ">=":
		return c >= 0, true
	case "<":
		return c < 0, true
	case "<=":
		return c <= 0, true
	case "~":
		upper := semver{major: target.major, minor: target.minor + 1}
		return c >= 0 && cmpSemver(v, upper) < 0, true
	case "^":
		var upper semver
		if target.major > 0 {
			upper = semver{major: target.major + 1}
		} else if target.minor > 0 {
			upper = semver{minor: target.minor + 1}
		} else {
			upper = semver{patch: target.patch + 1}
		}
		return c >= 0 && cmpSemver(v, upper) < 0, true
	default:
		return false, false
	}
}

func checkSemverCompat(rangeStr, version string) (string, string) {
	v, ok := parseSemver(version)
	if !ok {
		return "unknown", fmt.Sprintf("Target version %q is not valid semver", version)
	}
	trimmed := strings.TrimSpace(rangeStr)
	if trimmed == "" {
		return "unknown", "Declared range is empty"
	}
	if protocolRe.MatchString(trimmed) {
		return "unknown", fmt.Sprintf("Non-semver protocol range %q cannot be evaluated statically", trimmed)
	}
	anyUnknown := false
	for _, b := range strings.Split(trimmed, "||") {
		branch := strings.TrimSpace(b)
		if branch == "" {
			return "unknown", fmt.Sprintf("Malformed range %q", trimmed)
		}
		if hyphenRe.MatchString(branch) {
			return "unknown", fmt.Sprintf("Hyphen range %q is not supported by built-in evaluator", trimmed)
		}
		branchState := 1 // 1=true, 0=false, -1=unknown
		for _, comp := range strings.Fields(branch) {
			sat, known := evalComparator(*v, comp)
			if !known {
				anyUnknown = true
				branchState = -1
				break
			}
			if !sat {
				branchState = 0
				break
			}
		}
		if branchState == 1 {
			return "compatible", fmt.Sprintf("Version %s satisfies %q", version, trimmed)
		}
	}
	if anyUnknown {
		return "unknown", fmt.Sprintf("Unsupported range syntax %q", trimmed)
	}
	return "incompatible", fmt.Sprintf("Version %s does not satisfy %q", version, trimmed)
}

type pkgInfo struct {
	name         string
	version      *string
	manifestPath *string
	raw          map[string]any
}

type depEdge struct {
	from, to, edgeType, rng string
}

type workspace struct {
	packages           map[string]pkgInfo
	localEdges         []depEdge
	depsByPkg          map[string][]string
	reverseEdges       map[string][]depEdge
	externalBoundaries []string
}

func collectManifests(rootDir string) ([]string, error) {
	info, err := os.Stat(rootDir)
	if err != nil || !info.IsDir() {
		return nil, cli.Invalid("Manifest directory does not exist: %q", rootDir)
	}
	files := []string{}
	var walk func(string) error
	walk = func(dir string) error {
		entries, err := os.ReadDir(dir)
		if err != nil {
			return err
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
		for _, e := range entries {
			if e.Name() == "node_modules" || e.Name() == ".git" {
				continue
			}
			full := filepath.Join(dir, e.Name())
			if e.IsDir() {
				if err := walk(full); err != nil {
					return err
				}
			} else if e.Name() == "package.json" {
				files = append(files, full)
			}
		}
		return nil
	}
	if err := walk(rootDir); err != nil {
		return nil, cli.Invalid("Failed reading %q: %v", rootDir, err)
	}
	if len(files) == 0 {
		return nil, cli.Invalid("No package.json files found under %q", rootDir)
	}
	return files, nil
}

func loadWorkspace(manifestsDir string, graphRaw any) (*workspace, error) {
	pkgs := map[string]pkgInfo{}
	if manifestsDir != "" {
		base, err := filepath.Abs(manifestsDir)
		if err != nil {
			return nil, cli.Invalid("Cannot resolve %q: %v", manifestsDir, err)
		}
		files, err := collectManifests(base)
		if err != nil {
			return nil, err
		}
		for _, f := range files {
			raw, err := cli.ReadJSONFile(f, "package.json")
			if err != nil {
				return nil, err
			}
			obj, ok := cli.AsObject(raw)
			if !ok {
				return nil, cli.Invalid("Invalid package.json at %q", f)
			}
			name, ok := cli.AsString(obj["name"])
			if !ok || strings.TrimSpace(name) == "" {
				return nil, cli.Invalid("Manifest %q is missing a package name", f)
			}
			if _, dup := pkgs[name]; dup {
				return nil, cli.Invalid("Duplicate local package name: %q", name)
			}
			rel, _ := filepath.Rel(base, f)
			relPosix := filepath.ToSlash(rel)
			var ver *string
			if v, ok := cli.AsString(obj["version"]); ok {
				ver = &v
			}
			pkgs[name] = pkgInfo{name: name, version: ver, manifestPath: &relPosix, raw: obj}
		}
	} else if graphRaw != nil {
		gObj, ok := cli.AsObject(graphRaw)
		if !ok {
			return nil, cli.Invalid("Graph input must be a JSON object with schema_version: 1 and a packages array")
		}
		if ver, ok := cli.AsInt(gObj["schema_version"]); !ok || ver != 1 {
			return nil, cli.Invalid("Graph input must be a JSON object with schema_version: 1 and a packages array")
		}
		rawPkgs, ok := cli.AsSlice(gObj["packages"])
		if !ok {
			return nil, cli.Invalid("Graph input must be a JSON object with schema_version: 1 and a packages array")
		}
		for _, item := range rawPkgs {
			obj, ok := cli.AsObject(item)
			if !ok {
				return nil, cli.Invalid("Each package in graph input must declare a non-empty name")
			}
			name, ok := cli.AsString(obj["name"])
			if !ok || strings.TrimSpace(name) == "" {
				return nil, cli.Invalid("Each package in graph input must declare a non-empty name")
			}
			if _, dup := pkgs[name]; dup {
				return nil, cli.Invalid("Duplicate local package name: %q", name)
			}
			var ver, mp *string
			if v, ok := cli.AsString(obj["version"]); ok {
				ver = &v
			}
			if p, ok := cli.AsString(obj["manifest_path"]); ok {
				mp = &p
			}
			pkgs[name] = pkgInfo{name: name, version: ver, manifestPath: mp, raw: obj}
		}
	} else {
		return nil, cli.Invalid("Specify either --manifests-dir <dir> or --graph <file>")
	}

	names := make([]string, 0, len(pkgs))
	for n := range pkgs {
		names = append(names, n)
	}
	sort.Strings(names)

	localEdges := []depEdge{}
	extSet := map[string]bool{}
	depsByPkg := map[string][]string{}
	revEdges := map[string][]depEdge{}
	for _, n := range names {
		depsByPkg[n] = []string{}
		revEdges[n] = []depEdge{}
	}

	for _, n := range names {
		raw := pkgs[n].raw
		for _, field := range edgeFields {
			table, ok := cli.AsObject(raw[field])
			if !ok {
				continue
			}
			targets := make([]string, 0, len(table))
			for t := range table {
				targets = append(targets, t)
			}
			sort.Strings(targets)
			for _, t := range targets {
				rng := fmt.Sprint(table[t])
				if _, isLocal := pkgs[t]; isLocal {
					e := depEdge{from: n, to: t, edgeType: field, rng: rng}
					localEdges = append(localEdges, e)
					depsByPkg[n] = append(depsByPkg[n], t)
					revEdges[t] = append(revEdges[t], e)
				} else {
					extSet[t] = true
				}
			}
		}
	}

	ext := make([]string, 0, len(extSet))
	for e := range extSet {
		ext = append(ext, e)
	}
	sort.Strings(ext)

	return &workspace{
		packages:           pkgs,
		localEdges:         localEdges,
		depsByPkg:          depsByPkg,
		reverseEdges:       revEdges,
		externalBoundaries: ext,
	}, nil
}

func parseListArg(values []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, v := range values {
		for _, part := range strings.Split(v, ",") {
			s := strings.TrimSpace(part)
			if s != "" && !seen[s] {
				seen[s] = true
				out = append(out, s)
			}
		}
	}
	sort.Strings(out)
	return out
}

func parseNewVersions(values []string) (map[string]string, error) {
	out := map[string]string{}
	for _, entry := range parseListArg(values) {
		idx := strings.IndexByte(entry, '=')
		if idx <= 0 || idx == len(entry)-1 {
			return nil, cli.Invalid("Invalid --new-version %q; expected format <package>=<semver>", entry)
		}
		out[strings.TrimSpace(entry[:idx])] = strings.TrimSpace(entry[idx+1:])
	}
	return out, nil
}

func loadCochanges(raw any, changedSet map[string]bool) ([]map[string]any, error) {
	if raw == nil {
		return []map[string]any{}, nil
	}
	var list []any
	if arr, ok := cli.AsSlice(raw); ok {
		list = arr
	} else if obj, ok := cli.AsObject(raw); ok {
		if hints, ok := cli.AsSlice(obj["hints"]); ok {
			list = hints
		}
	}
	if list == nil {
		return nil, cli.Invalid("Co-change file must be a JSON array or an object with a hints array")
	}
	out := []map[string]any{}
	for _, item := range list {
		obj, ok := cli.AsObject(item)
		if !ok {
			return nil, cli.Invalid("Each co-change hint must specify string source and target")
		}
		src, ok1 := cli.AsString(obj["source"])
		tgt, ok2 := cli.AsString(obj["target"])
		if !ok1 || !ok2 {
			return nil, cli.Invalid("Each co-change hint must specify string source and target")
		}
		reason, _ := cli.AsString(obj["reason"])
		if changedSet[src] || changedSet[tgt] {
			out = append(out, map[string]any{
				"note":   "Contextual co-change signal only; not a manifest dependency edge.",
				"reason": reason,
				"source": src,
				"target": tgt,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i]["source"].(string) != out[j]["source"].(string) {
			return out[i]["source"].(string) < out[j]["source"].(string)
		}
		return out[i]["target"].(string) < out[j]["target"].(string)
	})
	return out, nil
}

func validateWorkspace(ws *workspace) map[string]any {
	names := make([]string, 0, len(ws.packages))
	for n := range ws.packages {
		names = append(names, n)
	}
	sort.Strings(names)
	cycles, _ := graph.ComputeDependencyWaves(names, ws.depsByPkg)
	pkgList := make([]map[string]any, 0, len(names))
	for _, n := range names {
		p := ws.packages[n]
		pkgList = append(pkgList, map[string]any{
			"manifest_path": p.manifestPath,
			"name":          p.name,
			"version":       p.version,
		})
	}
	status := "ok"
	if len(cycles) > 0 {
		status = "adverse"
	}
	return map[string]any{
		"cycles":              cycles,
		"external_boundaries": ws.externalBoundaries,
		"local_edge_count":    len(ws.localEdges),
		"local_package_count": len(names),
		"packages":            pkgList,
		"schema_version":      1,
		"status":              status,
		"tool":                "impact",
	}
}

func analyzeAffected(ws *workspace, changed []string, newVers map[string]string, cochangeRaw any) (map[string]any, error) {
	if len(changed) == 0 {
		return nil, cli.Invalid("affected requires at least one package via --changed")
	}
	changedSet := map[string]bool{}
	for _, p := range changed {
		if _, ok := ws.packages[p]; !ok {
			return nil, cli.Invalid("Changed package %q was not found in local workspace", p)
		}
		changedSet[p] = true
	}

	dist := map[string]int{}
	pathsTo := map[string][][]string{}
	queue := append([]string(nil), changed...)
	for _, p := range changed {
		dist[p] = 0
		pathsTo[p] = [][]string{{p}}
	}
	for len(queue) > 0 {
		curr := queue[0]
		queue = queue[1:]
		d := dist[curr]
		incoming := append([]depEdge(nil), ws.reverseEdges[curr]...)
		sort.Slice(incoming, func(i, j int) bool {
			if incoming[i].from != incoming[j].from {
				return incoming[i].from < incoming[j].from
			}
			return incoming[i].edgeType < incoming[j].edgeType
		})
		for _, e := range incoming {
			consumer := e.from
			nextDist := d + 1
			ext := make([][]string, 0, len(pathsTo[curr]))
			for _, suffix := range pathsTo[curr] {
				row := append([]string{fmt.Sprintf("%s --%s--> %s", consumer, e.edgeType, suffix[0])}, suffix[1:]...)
				ext = append(ext, row)
			}
			if prevDist, seen := dist[consumer]; !seen {
				dist[consumer] = nextDist
				pathsTo[consumer] = ext
				queue = append(queue, consumer)
			} else if prevDist == nextDist {
				pathsTo[consumer] = append(pathsTo[consumer], ext...)
			}
		}
	}

	affectedNames := []string{}
	for n := range dist {
		if !changedSet[n] {
			affectedNames = append(affectedNames, n)
		}
	}
	sort.Strings(affectedNames)

	affectedConsumers := make([]map[string]any, 0, len(affectedNames))
	for _, name := range affectedNames {
		etSet := map[string]bool{}
		direct := false
		for _, e := range ws.localEdges {
			if e.from == name && changedSet[e.to] {
				direct = true
				etSet[e.edgeType] = true
			}
		}
		etList := make([]string, 0, len(etSet))
		for t := range etSet {
			etList = append(etList, t)
		}
		sort.Strings(etList)

		pSet := map[string]bool{}
		paths := []string{}
		for _, p := range pathsTo[name] {
			s := strings.Join(p, " ")
			if !pSet[s] {
				pSet[s] = true
				paths = append(paths, s)
			}
		}
		sort.Strings(paths)

		affectedConsumers = append(affectedConsumers, map[string]any{
			"direct":        direct,
			"distance":      dist[name],
			"edge_types":    etList,
			"manifest_path": ws.packages[name].manifestPath,
			"name":          name,
			"paths":         paths,
		})
	}

	compat := []map[string]any{}
	for _, e := range ws.localEdges {
		if !changedSet[e.to] {
			continue
		}
		var targetVer *string
		if nv, ok := newVers[e.to]; ok {
			v := nv
			targetVer = &v
		} else if ws.packages[e.to].version != nil {
			v := *ws.packages[e.to].version
			targetVer = &v
		}
		var cState, cReason string
		if targetVer != nil {
			cState, cReason = checkSemverCompat(e.rng, *targetVer)
		} else {
			cState = "unknown"
			cReason = fmt.Sprintf("Target package %q has no declared version", e.to)
		}
		compat = append(compat, map[string]any{
			"compatibility":  cState,
			"consumer":       e.from,
			"declared_range": e.rng,
			"edge_type":      e.edgeType,
			"reason":         cReason,
			"target":         e.to,
			"target_version": targetVer,
		})
	}
	sort.Slice(compat, func(i, j int) bool {
		a, b := compat[i], compat[j]
		if a["consumer"].(string) != b["consumer"].(string) {
			return a["consumer"].(string) < b["consumer"].(string)
		}
		if a["target"].(string) != b["target"].(string) {
			return a["target"].(string) < b["target"].(string)
		}
		return a["edge_type"].(string) < b["edge_type"].(string)
	})

	closure := append(append([]string(nil), changed...), affectedNames...)
	cycles, waves := graph.ComputeDependencyWaves(closure, ws.depsByPkg)
	cochanges, err := loadCochanges(cochangeRaw, changedSet)
	if err != nil {
		return nil, err
	}

	questions := []string{}
	peerPairs := []string{}
	incompatCount, unknownCount := 0, 0
	for _, c := range compat {
		if c["edge_type"] == "peerDependencies" {
			peerPairs = append(peerPairs, fmt.Sprintf("%s->%s", c["consumer"], c["target"]))
		}
		if c["compatibility"] == "incompatible" {
			incompatCount++
		} else if c["compatibility"] == "unknown" {
			unknownCount++
		}
	}
	if len(peerPairs) > 0 {
		questions = append(questions, fmt.Sprintf("Peer dependency edges exist (%s): verify host peer satisfaction and single-runtime-instance invariants.", strings.Join(peerPairs, ", ")))
	}
	if len(cycles) > 0 {
		questions = append(questions, fmt.Sprintf("Affected subgraph contains %d dependency cycle(s): verify whether cyclic packages must be released and rolled back atomically.", len(cycles)))
	}
	if len(ws.externalBoundaries) > 0 {
		questions = append(questions, fmt.Sprintf("Workspace references %d external/unresolved package(s); reachability covers local manifests only and does not prove absence of downstream breakage outside this graph.", len(ws.externalBoundaries)))
	}

	status := "ok"
	if incompatCount > 0 || len(cycles) > 0 {
		status = "adverse"
	} else if unknownCount > 0 {
		status = "incomplete"
	}

	return map[string]any{
		"affected_consumers":  affectedConsumers,
		"changed_packages":    changed,
		"cochange_hints":      cochanges,
		"compatibility":       compat,
		"cycles":              cycles,
		"external_boundaries": ws.externalBoundaries,
		"schema_version":      1,
		"status":              status,
		"summary": map[string]any{
			"affected_consumer_count":  len(affectedConsumers),
			"cochange_hint_count":      len(cochanges),
			"cycle_count":              len(cycles),
			"incompatible_range_count": incompatCount,
			"unknown_range_count":      unknownCount,
		},
		"tool":                   "impact",
		"verification_questions": questions,
		"waves":                  waves,
	}, nil
}

func analyzeWaves(ws *workspace, changed []string) (map[string]any, error) {
	scope := "workspace"
	nodes := []string{}
	if len(changed) > 0 {
		aff, err := analyzeAffected(ws, changed, map[string]string{}, nil)
		if err != nil {
			return nil, err
		}
		scope = "affected_closure"
		nodes = append(nodes, changed...)
		for _, c := range aff["affected_consumers"].([]map[string]any) {
			nodes = append(nodes, c["name"].(string))
		}
	} else {
		for n := range ws.packages {
			nodes = append(nodes, n)
		}
	}
	sort.Strings(nodes)
	cycles, waves := graph.ComputeDependencyWaves(nodes, ws.depsByPkg)
	status := "ok"
	if len(cycles) > 0 {
		status = "adverse"
	}
	return map[string]any{
		"cycles":              cycles,
		"external_boundaries": ws.externalBoundaries,
		"package_count":       len(nodes),
		"schema_version":      1,
		"scope":               scope,
		"status":              status,
		"tool":                "impact",
		"waves":               waves,
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{"# Change-impact report", "", fmt.Sprintf("- Status: `%s`", r["status"])}
	if changed, ok := r["changed_packages"].([]string); ok {
		s := r["summary"].(map[string]any)
		ch := make([]string, len(changed))
		for i, p := range changed {
			ch[i] = "`" + p + "`"
		}
		lines = append(lines,
			fmt.Sprintf("- Changed packages: %s", strings.Join(ch, ", ")),
			fmt.Sprintf("- Affected local consumers: %v", s["affected_consumer_count"]),
			fmt.Sprintf("- Incompatible ranges: %v (unknown: %v)", s["incompatible_range_count"], s["unknown_range_count"]),
			fmt.Sprintf("- Cycles in affected subgraph: %v", s["cycle_count"]),
		)
	}
	if waves, ok := r["waves"].([]graph.Wave); ok {
		lines = append(lines, "", "## Migration waves", "")
		for _, w := range waves {
			tag := ""
			if w.ContainsCycle {
				tag = " (contains cycle)"
			}
			m := make([]string, len(w.Members))
			for i, name := range w.Members {
				m[i] = "`" + name + "`"
			}
			lines = append(lines, fmt.Sprintf("- Wave %d%s: %s", w.Wave, tag, strings.Join(m, ", ")))
		}
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{
			ValueFlags: []string{"cochanges", "graph", "manifests-dir"},
			MultiFlags: []string{"changed", "new-version"},
		})
		if err != nil {
			return cli.ExitInvalid, err
		}
		if flags.Help || len(pos) == 0 {
			fmt.Print(usage)
			if flags.Help {
				return cli.ExitOK, nil
			}
			return cli.ExitInvalid, nil
		}
		var graphRaw any
		if flags.Values["graph"] != "" {
			graphRaw, err = cli.ReadJSONFile(flags.Values["graph"], "graph JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
		}
		ws, err := loadWorkspace(flags.Values["manifests-dir"], graphRaw)
		if err != nil {
			return cli.ExitInvalid, err
		}

		cmd := pos[0]
		switch cmd {
		case "validate":
			report := validateWorkspace(ws)
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			if flags.Strict && report["status"] != "ok" {
				return cli.ExitFinding, nil
			}
			return cli.ExitOK, nil
		case "affected":
			changed := parseListArg(flags.Multi["changed"])
			newVers, err := parseNewVersions(flags.Multi["new-version"])
			if err != nil {
				return cli.ExitInvalid, err
			}
			var coRaw any
			if flags.Values["cochanges"] != "" {
				coRaw, err = cli.ReadJSONFile(flags.Values["cochanges"], "co-changes JSON")
				if err != nil {
					return cli.ExitInvalid, err
				}
			}
			report, err := analyzeAffected(ws, changed, newVers, coRaw)
			if err != nil {
				return cli.ExitInvalid, err
			}
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			if flags.Strict && report["status"] != "ok" {
				return cli.ExitFinding, nil
			}
			return cli.ExitOK, nil
		case "waves":
			changed := parseListArg(flags.Multi["changed"])
			report, err := analyzeWaves(ws, changed)
			if err != nil {
				return cli.ExitInvalid, err
			}
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			if flags.Strict && report["status"] != "ok" {
				return cli.ExitFinding, nil
			}
			return cli.ExitOK, nil
		default:
			return cli.ExitInvalid, cli.Invalid("Unknown subcommand: %q", cmd)
		}
	}, usage)
}
