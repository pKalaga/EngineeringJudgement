package main

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/casebook validate <cases-dir> [--format json|markdown] [--output <file>] [--force] [--strict]
  go run ./tools/go/cmd/casebook index <cases-dir> [--format json|markdown] [--output <file>] [--force]
  go run ./tools/go/cmd/casebook export <cases-dir> --mode learner|review [--case <id>] [--format json|markdown] [--output <file>] [--force]

Deterministic engineering-judgment casebook validator, indexer, and exporter.
Learner exports strictly strip worked_explanation, counterexample, scope_limits, and rubric.
Companion exercises are standard runnable tests executed explicitly via unittest.

Exit codes:
  0  Completed cleanly
  1  Validation finding under --strict
  2  Invalid input, missing companion exercise, unknown case id, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

var (
	learnerFields = []string{
		"companion_exercise", "difficulty", "domain", "id",
		"permitted_context", "scenario", "task", "title",
	}
	reviewFields = []string{
		"companion_exercise", "counterexample", "difficulty", "domain", "id",
		"permitted_context", "rubric", "scenario", "scope_limits", "task",
		"title", "worked_explanation",
	}
)

func loadCases(casesDir string) ([]map[string]any, error) {
	absDir, err := filepath.Abs(casesDir)
	if err != nil {
		return nil, cli.Invalid("Cannot resolve %q: %v", casesDir, err)
	}
	info, err := os.Stat(absDir)
	if err != nil || !info.IsDir() {
		return nil, cli.Invalid("Cases directory does not exist: %q", casesDir)
	}
	baseRoot := filepath.Dir(absDir)
	entries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, cli.Invalid("Cannot read cases directory %q: %v", casesDir, err)
	}
	files := []string{}
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") {
			files = append(files, e.Name())
		}
	}
	sort.Strings(files)
	if len(files) == 0 {
		return nil, cli.Invalid("No case JSON files found in %q", casesDir)
	}

	seen := map[string]bool{}
	cases := []map[string]any{}
	reqFields := []string{"id", "title", "domain", "difficulty", "scenario", "task", "worked_explanation"}

	for _, name := range files {
		raw, err := cli.ReadJSONFile(filepath.Join(absDir, name), fmt.Sprintf("case %q", name))
		if err != nil {
			return nil, err
		}
		obj, ok := cli.AsObject(raw)
		if !ok {
			return nil, cli.Invalid("Case file %q must contain a JSON object", name)
		}
		if ver, ok := cli.AsInt(obj["schema_version"]); !ok || ver != 1 {
			return nil, cli.Invalid("Case %q must declare schema_version: 1", name)
		}
		for _, rf := range reqFields {
			s, ok := cli.AsString(obj[rf])
			if !ok || strings.TrimSpace(s) == "" {
				return nil, cli.Invalid("Case %q is missing non-empty string field %q", name, rf)
			}
		}
		cid := strings.TrimSpace(obj["id"].(string))
		if seen[cid] {
			return nil, cli.Invalid("Duplicate case id: %q", cid)
		}
		seen[cid] = true

		var compAny any
		if obj["companion_exercise"] != nil {
			cs, ok := cli.AsString(obj["companion_exercise"])
			if !ok || strings.TrimSpace(cs) == "" {
				return nil, cli.Invalid("Case %q companion_exercise must be a non-empty relative path or null", cid)
			}
			if filepath.IsAbs(cs) || strings.Contains(cs, "\\") || strings.Contains(cs, "..") {
				return nil, cli.Invalid("Case %q companion_exercise must stay within the casebook root", cid)
			}
			resolved := filepath.Clean(filepath.Join(baseRoot, filepath.FromSlash(cs)))
			if !strings.HasPrefix(resolved, baseRoot+string(filepath.Separator)) {
				return nil, cli.Invalid("Case %q companion_exercise must stay within the casebook root", cid)
			}
			if _, statErr := os.Stat(resolved); statErr != nil {
				return nil, cli.Invalid("Case %q references missing companion_exercise %q", cid, cs)
			}
			compAny = path.Clean(cs)
		}

		permitted := []string{}
		if arr, ok := cli.AsSlice(obj["permitted_context"]); ok {
			for _, x := range arr {
				permitted = append(permitted, fmt.Sprint(x))
			}
		}
		rubric := []string{}
		if arr, ok := cli.AsSlice(obj["rubric"]); ok {
			for _, x := range arr {
				rubric = append(rubric, fmt.Sprint(x))
			}
		}
		if len(rubric) == 0 {
			return nil, cli.Invalid("Case %q must declare at least one rubric item", cid)
		}

		ce, _ := cli.AsString(obj["counterexample"])
		sl, _ := cli.AsString(obj["scope_limits"])
		cases = append(cases, map[string]any{
			"companion_exercise": compAny,
			"counterexample":     strings.TrimSpace(ce),
			"difficulty":         strings.TrimSpace(obj["difficulty"].(string)),
			"domain":             strings.TrimSpace(obj["domain"].(string)),
			"id":                 cid,
			"permitted_context":  permitted,
			"rubric":             rubric,
			"scenario":           strings.TrimSpace(obj["scenario"].(string)),
			"scope_limits":       strings.TrimSpace(sl),
			"task":               strings.TrimSpace(obj["task"].(string)),
			"title":              strings.TrimSpace(obj["title"].(string)),
			"worked_explanation": strings.TrimSpace(obj["worked_explanation"].(string)),
		})
	}
	sort.Slice(cases, func(i, j int) bool { return cases[i]["id"].(string) < cases[j]["id"].(string) })
	return cases, nil
}

func buildIndex(dir string) (map[string]any, error) {
	cases, err := loadCases(dir)
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(cases))
	for _, c := range cases {
		items = append(items, map[string]any{
			"companion_exercise":     c["companion_exercise"],
			"difficulty":             c["difficulty"],
			"domain":                 c["domain"],
			"has_companion_exercise": c["companion_exercise"] != nil,
			"id":                     c["id"],
			"title":                  c["title"],
		})
	}
	return map[string]any{
		"case_count":     len(items),
		"cases":          items,
		"schema_version": 1,
		"status":         "ok",
		"tool":           "casebook",
	}, nil
}

func exportCases(dir, mode, caseID string) (map[string]any, error) {
	if mode != "learner" && mode != "review" {
		return nil, cli.Invalid("export requires --mode learner or --mode review (got %q)", mode)
	}
	all, err := loadCases(dir)
	if err != nil {
		return nil, err
	}
	selected := []map[string]any{}
	for _, c := range all {
		if caseID == "" || c["id"].(string) == caseID {
			selected = append(selected, c)
		}
	}
	if caseID != "" && len(selected) == 0 {
		return nil, cli.Invalid("Unknown case id: %q", caseID)
	}
	keys := learnerFields
	if mode == "review" {
		keys = reviewFields
	}
	out := make([]map[string]any, 0, len(selected))
	for _, c := range selected {
		row := map[string]any{}
		for _, k := range keys {
			row[k] = c[k]
		}
		out = append(out, row)
	}
	return map[string]any{
		"case_count":       len(out),
		"cases":            out,
		"mode":             mode,
		"schema_version":   1,
		"spoilers_stripped": mode == "learner",
		"status":           "ok",
		"tool":             "casebook",
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	lines := []string{"# Engineering judgment casebook", ""}
	if mode, ok := r["mode"].(string); ok {
		lines = append(lines,
			fmt.Sprintf("- Export mode: `%s` (spoilers stripped: `%v`)", mode, r["spoilers_stripped"]),
			fmt.Sprintf("- Cases: %v", r["case_count"]),
		)
		for _, c := range r["cases"].([]map[string]any) {
			lines = append(lines, "", fmt.Sprintf("## %s: %s", c["id"], c["title"]), "")
			lines = append(lines, fmt.Sprintf("- Domain: `%s` | Difficulty: `%s`", c["domain"], c["difficulty"]))
			lines = append(lines, "", "### Scenario", "", c["scenario"].(string))
			lines = append(lines, "", "### Task", "", c["task"].(string))
			if mode == "review" {
				lines = append(lines, "", "### Worked explanation", "", c["worked_explanation"].(string))
			}
		}
	} else {
		lines = append(lines, fmt.Sprintf("- Cases: %v", r["case_count"]))
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{ValueFlags: []string{"case", "mode"}})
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
		cmd := pos[0]
		if len(pos) < 2 {
			return cli.ExitInvalid, cli.Invalid("%s requires a cases directory path", cmd)
		}
		switch cmd {
		case "validate", "index":
			report, err := buildIndex(pos[1])
			if err != nil {
				return cli.ExitInvalid, err
			}
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			return cli.ExitOK, nil
		case "export":
			report, err := exportCases(pos[1], flags.Values["mode"], flags.Values["case"])
			if err != nil {
				return cli.ExitInvalid, err
			}
			if err := cli.RenderOutput(report, renderMarkdown, flags); err != nil {
				return cli.ExitInvalid, err
			}
			return cli.ExitOK, nil
		default:
			return cli.ExitInvalid, cli.Invalid("Unknown subcommand: %q", cmd)
		}
	}, usage)
}
