package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/pKalaga/EngineeringJudgement/tools/go/internal/cli"
)

const usage = `Usage:
  go run ./tools/go/cmd/prose-lint [check] <file1.md> [file2.md ...] [--glossary <glossary.json>] [--format json|markdown] [--output <file>] [--force] [--strict]

Deterministic advisory prose linter for Markdown documents.
Skips YAML frontmatter, fenced code blocks, inline code, and blockquotes so
exact technical data and quotations are never flagged.

Exit codes:
  0  Completed cleanly (check JSON status: ok | adverse)
  1  Advisory findings present under --strict
  2  Invalid input, missing file, malformed glossary, or CLI usage error
  3  Refused to overwrite existing --output file without --force
`

type lintRule struct {
	id         string
	pattern    *regexp.Regexp
	groupIndex int
	suggestion string
}

var (
	baseRules = []lintRule{
		{
			id:         "minimizer",
			pattern:    regexp.MustCompile(`(?i)\b(?:simply|easily|obviously|effortlessly|trivially|trivial|just\s+(?:run|click|add|copy|install|use|pass|call|set|edit))\b`),
			suggestion: "Remove minimizing phrasing and state the step or fact directly.",
		},
		{
			id:         "latin_abbreviation",
			pattern:    regexp.MustCompile(`(?i)\b(?:e\.g\.|i\.e\.|etc\.)`),
			suggestion: "Prefer plain English ('for example', 'that is', or explicit items).",
		},
		{
			id:         "expletive_opening",
			pattern:    regexp.MustCompile(`(?:^|[.!?]\s+)(There (?:is|are|was|were)|It is (?:important|worth|essential|crucial) to note(?: that)?)\b`),
			groupIndex: 1,
			suggestion: "Start with the real subject and active verb instead of a dummy subject.",
		},
		{
			id:         "stacked_hedge",
			pattern:    regexp.MustCompile(`(?i)\b(?:could|might|may)\s+(?:potentially|possibly|perhaps)\b`),
			suggestion: "Use a single honest uncertainty word (for example, 'may') or name the missing evidence.",
		},
		{
			id:         "stock_filler",
			pattern:    regexp.MustCompile(`(?i)\b(?:seamless|seamlessly|game-changing|pivotal|delve|tapestry|cutting-edge|best-in-class|state-of-the-art)\b`),
			suggestion: "Replace stock praise with the concrete mechanism or measured outcome.",
		},
		{
			id:         "nominalization",
			pattern:    regexp.MustCompile(`(?i)\b(?:utilizes?|utilized|utilizing|facilitates?|facilitated|in order to|due to the fact that|at this point in time|make a determination|perform a comparison|perform validation)\b`),
			suggestion: "Use a shorter direct verb or connector ('use', 'help', 'to', 'because', 'now', 'decide', 'compare', 'validate').",
		},
		{
			id:         "ambiguous_and_or",
			pattern:    regexp.MustCompile(`(?i)\band/or\b`),
			suggestion: "Replace 'and/or' with 'A, B, or both', or split into explicit conditions.",
		},
		{
			id:         "non_inclusive_term",
			pattern:    regexp.MustCompile(`(?i)\b(?:whitelists?|whitelisted|blacklists?|blacklisted|sanity checks?|dummy values?|master/slave)\b`),
			suggestion: "Prefer neutral terminology ('allowlist', 'denylist', 'smoke check', 'placeholder', 'main/replica').",
		},
	}
	vagueLinkRe = regexp.MustCompile(`(?i)\[(here|click here|this link|link|read more|more info|this page|this doc)\]\(([^)\s]+)\)`)
	urlRe       = regexp.MustCompile(`\]\(([^)]+)\)`)
	fenceRe     = regexp.MustCompile("^\\s*(`{3,}|~{3,})")
)

func blankInlineCode(line string) string {
	b := []byte(line)
	n := len(b)
	for i := 0; i < n; {
		if b[i] == '`' {
			j := i
			for j < n && b[j] == '`' {
				j++
			}
			ticks := strings.Repeat("`", j-i)
			rel := strings.Index(line[j:], ticks)
			if rel >= 0 {
				end := j + rel + len(ticks)
				for k := i; k < end; k++ {
					b[k] = ' '
				}
				i = end
				continue
			}
		}
		i++
	}
	return string(b)
}

func blankURLs(line string) string {
	return urlRe.ReplaceAllStringFunc(line, func(m string) string {
		if len(m) < 3 {
			return m
		}
		return "](" + strings.Repeat(" ", len(m)-3) + ")"
	})
}

func loadGlossaryRules(raw any) ([]lintRule, error) {
	if raw == nil {
		return nil, nil
	}
	obj, ok := cli.AsObject(raw)
	if !ok {
		return nil, cli.Invalid("Glossary must be a JSON object with schema_version: 1")
	}
	if ver, ok := cli.AsInt(obj["schema_version"]); !ok || ver != 1 {
		return nil, cli.Invalid("Glossary must be a JSON object with schema_version: 1")
	}
	terms, ok := cli.AsObject(obj["terms"])
	if !ok {
		return nil, cli.Invalid("Glossary must contain a terms object mapping canonical term -> array of disallowed synonyms")
	}
	keys := make([]string, 0, len(terms))
	for k := range terms {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	rules := []lintRule{}
	for _, canonical := range keys {
		arr, ok := cli.AsSlice(terms[canonical])
		if !ok {
			return nil, cli.Invalid("Glossary entry %q must map to an array of strings", canonical)
		}
		for _, item := range arr {
			syn, ok := cli.AsString(item)
			if !ok || strings.TrimSpace(syn) == "" {
				return nil, cli.Invalid("Glossary entry %q contains an empty synonym", canonical)
			}
			trimmed := strings.TrimSpace(syn)
			rules = append(rules, lintRule{
				id:         "glossary_term",
				pattern:    regexp.MustCompile(`(?i)\b` + regexp.QuoteMeta(trimmed) + `\b`),
				suggestion: fmt.Sprintf("Use the canonical project term %q instead of %q.", canonical, trimmed),
			})
		}
	}
	return rules, nil
}

func lintMarkdown(text, fileLabel string, glossary []lintRule) []map[string]any {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	findings := []map[string]any{}

	startIdx := 0
	if len(lines) > 0 && strings.TrimSpace(lines[0]) == "---" {
		for j := 1; j < len(lines); j++ {
			if strings.TrimSpace(lines[j]) == "---" {
				startIdx = j + 1
				break
			}
		}
	}

	inFence := false
	var fenceChar byte
	fenceLen := 0
	allRules := append(append([]lintRule(nil), baseRules...), glossary...)

	for idx := startIdx; idx < len(lines); idx++ {
		raw := lines[idx]
		lineNum := idx + 1
		if fm := fenceRe.FindStringSubmatch(raw); fm != nil {
			marker := fm[1]
			if !inFence {
				inFence = true
				fenceChar = marker[0]
				fenceLen = len(marker)
			} else if marker[0] == fenceChar && len(marker) >= fenceLen {
				inFence = false
			}
			continue
		}
		if inFence || strings.HasPrefix(strings.TrimLeft(raw, " \t"), ">") {
			continue
		}

		noInline := blankInlineCode(raw)
		for _, m := range vagueLinkRe.FindAllStringSubmatch(noInline, -1) {
			findings = append(findings, map[string]any{
				"file":       fileLabel,
				"line":       lineNum,
				"match":      m[1],
				"rule":       "vague_link_text",
				"suggestion": "Replace generic link text with the name of the destination.",
			})
		}

		prose := blankURLs(noInline)
		for _, rule := range allRules {
			for _, m := range rule.pattern.FindAllStringSubmatch(prose, -1) {
				matched := strings.TrimSpace(m[rule.groupIndex])
				findings = append(findings, map[string]any{
					"file":       fileLabel,
					"line":       lineNum,
					"match":      matched,
					"rule":       rule.id,
					"suggestion": rule.suggestion,
				})
			}
		}
	}
	return findings
}

func lintFiles(paths []string, glossaryRaw any) (map[string]any, error) {
	if len(paths) == 0 {
		return nil, cli.Invalid("Provide at least one Markdown file to lint")
	}
	glossary, err := loadGlossaryRules(glossaryRaw)
	if err != nil {
		return nil, err
	}
	cwd, err := os.Getwd()
	if err != nil {
		return nil, cli.Invalid("Cannot determine working directory: %v", err)
	}
	cwd, _ = filepath.EvalSymlinks(cwd)

	type inputItem struct{ label, raw string }
	items := make([]inputItem, 0, len(paths))
	for _, p := range paths {
		abs, err := filepath.Abs(p)
		if err != nil {
			return nil, cli.Invalid("Cannot resolve %q: %v", p, err)
		}
		if resolved, rerr := filepath.EvalSymlinks(abs); rerr == nil {
			abs = resolved
		}
		label := filepath.Base(abs)
		if rel, rerr := filepath.Rel(cwd, abs); rerr == nil && !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel) {
			label = filepath.ToSlash(rel)
		}
		items = append(items, inputItem{label: label, raw: p})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].label < items[j].label })

	findings := []map[string]any{}
	filesChecked := []string{}
	seen := map[string]bool{}
	for _, item := range items {
		if seen[item.label] {
			continue
		}
		seen[item.label] = true
		text, err := cli.ReadTextFile(item.raw, "Markdown")
		if err != nil {
			return nil, err
		}
		filesChecked = append(filesChecked, item.label)
		findings = append(findings, lintMarkdown(text, item.label, glossary)...)
	}

	sort.Slice(findings, func(i, j int) bool {
		a, b := findings[i], findings[j]
		if a["file"].(string) != b["file"].(string) {
			return a["file"].(string) < b["file"].(string)
		}
		if a["line"].(int) != b["line"].(int) {
			return a["line"].(int) < b["line"].(int)
		}
		if a["rule"].(string) != b["rule"].(string) {
			return a["rule"].(string) < b["rule"].(string)
		}
		return a["match"].(string) < b["match"].(string)
	})

	byRule := map[string]int{}
	for _, f := range findings {
		r := f["rule"].(string)
		byRule[r]++
	}
	status := "ok"
	if len(findings) > 0 {
		status = "adverse"
	}

	return map[string]any{
		"advisory":       true,
		"caveat":         "Advisory surface check only; passing lint does not verify factual accuracy, document structure, or writer voice.",
		"counts_by_rule": byRule,
		"files_checked":  filesChecked,
		"finding_count":  len(findings),
		"findings":       findings,
		"schema_version": 1,
		"status":         status,
		"tool":           "prose-lint",
	}, nil
}

func renderMarkdown(v any) string {
	r := v.(map[string]any)
	files := r["files_checked"].([]string)
	lines := []string{
		"# Advisory prose lint report", "",
		fmt.Sprintf("- Status: `%s` (%v finding(s) across %d file(s))", r["status"], r["finding_count"], len(files)),
		fmt.Sprintf("- Note: %s", r["caveat"]),
	}
	if findings, ok := r["findings"].([]map[string]any); ok && len(findings) > 0 {
		lines = append(lines, "", "| File | Line | Rule | Match | Suggestion |", "|---|---|---|---|---|")
		for _, f := range findings {
			lines = append(lines, fmt.Sprintf("| `%s` | %v | `%s` | `%s` | %s |", f["file"], f["line"], f["rule"], f["match"], f["suggestion"]))
		}
	}
	return strings.Join(lines, "\n") + "\n"
}

func main() {
	cli.Run(func() (int, error) {
		flags, pos, err := cli.ParseArgs(os.Args[1:], cli.Spec{ValueFlags: []string{"glossary"}})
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
		files := pos
		if pos[0] == "check" {
			files = pos[1:]
		}
		if len(files) == 0 {
			return cli.ExitInvalid, cli.Invalid("check requires at least one Markdown file path")
		}
		var glossaryRaw any
		if flags.Values["glossary"] != "" {
			glossaryRaw, err = cli.ReadJSONFile(flags.Values["glossary"], "glossary JSON")
			if err != nil {
				return cli.ExitInvalid, err
			}
		}
		report, err := lintFiles(files, glossaryRaw)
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
	}, usage)
}
