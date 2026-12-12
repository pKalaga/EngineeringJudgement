package cli

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
)

const (
	ExitOK      = 0
	ExitFinding = 1
	ExitInvalid = 2
	ExitExists  = 3
)

type Error struct {
	Message  string
	ExitCode int
}

func (e *Error) Error() string {
	return e.Message
}

func Invalid(format string, args ...any) error {
	return &Error{Message: fmt.Sprintf(format, args...), ExitCode: ExitInvalid}
}

func Exists(format string, args ...any) error {
	return &Error{Message: fmt.Sprintf(format, args...), ExitCode: ExitExists}
}

type Spec struct {
	ValueFlags []string
	MultiFlags []string
	BoolFlags  []string
}

type Flags struct {
	Format string
	Output string
	Force  bool
	Strict bool
	Help   bool
	Values map[string]string
	Multi  map[string][]string
	Bools  map[string]bool
}

func ParseArgs(argv []string, spec Spec) (Flags, []string, error) {
	valSet := map[string]bool{"format": true, "output": true}
	for _, f := range spec.ValueFlags {
		valSet[f] = true
	}
	multiSet := map[string]bool{}
	for _, f := range spec.MultiFlags {
		multiSet[f] = true
	}
	boolSet := map[string]bool{"help": true, "force": true, "strict": true}
	for _, f := range spec.BoolFlags {
		boolSet[f] = true
	}

	flags := Flags{
		Format: "json",
		Values: map[string]string{},
		Multi:  map[string][]string{},
		Bools:  map[string]bool{},
	}
	for f := range multiSet {
		flags.Multi[f] = []string{}
	}
	positionals := []string{}

	for i := 0; i < len(argv); i++ {
		tok := argv[i]
		if tok == "-h" || tok == "--help" {
			flags.Help = true
			continue
		}
		if tok == "--" {
			positionals = append(positionals, argv[i+1:]...)
			break
		}
		if !strings.HasPrefix(tok, "--") {
			if strings.HasPrefix(tok, "-") && len(tok) > 1 {
				return flags, nil, Invalid("Unknown option: %s", tok)
			}
			positionals = append(positionals, tok)
			continue
		}

		name := tok[2:]
		hasInline := false
		inlineVal := ""
		if idx := strings.IndexByte(name, '='); idx >= 0 {
			inlineVal = name[idx+1:]
			name = name[:idx]
			hasInline = true
		}

		if boolSet[name] {
			if hasInline {
				return flags, nil, Invalid("Flag --%s does not accept a value", name)
			}
			switch name {
			case "help":
				flags.Help = true
			case "force":
				flags.Force = true
			case "strict":
				flags.Strict = true
			default:
				flags.Bools[name] = true
			}
			continue
		}

		if valSet[name] || multiSet[name] {
			val := inlineVal
			if !hasInline {
				if i+1 >= len(argv) {
					return flags, nil, Invalid("Missing value for --%s", name)
				}
				i++
				val = argv[i]
			}
			if multiSet[name] {
				flags.Multi[name] = append(flags.Multi[name], val)
			} else {
				switch name {
				case "format":
					flags.Format = val
				case "output":
					flags.Output = val
				default:
					flags.Values[name] = val
				}
			}
			continue
		}

		return flags, nil, Invalid("Unknown option: --%s", name)
	}

	if flags.Format != "json" && flags.Format != "markdown" {
		return flags, nil, Invalid("Unsupported --format %q; expected \"json\" or \"markdown\"", flags.Format)
	}
	return flags, positionals, nil
}

func Round(value float64, decimals int) float64 {
	if math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	factor := math.Pow10(decimals)
	rounded := math.Round(value*factor) / factor
	if rounded == 0 {
		return 0
	}
	return rounded
}

// CanonicalJSON marshals any value with sorted keys, 2-space indent, no HTML escaping, and trailing newline.
func CanonicalJSON(v any) (string, error) {
	raw, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	var generic any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&generic); err != nil {
		return "", err
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(generic); err != nil {
		return "", err
	}
	return buf.String(), nil
}

func ReadTextFile(filePath, label string) (string, error) {
	if strings.TrimSpace(filePath) == "" {
		return "", Invalid("Missing %s file path", label)
	}
	data, err := os.ReadFile(filePath)
	if err != nil {
		return "", Invalid("Cannot read %s file %q: %v", label, filePath, err)
	}
	return string(data), nil
}

func ReadJSONFile(filePath, label string) (any, error) {
	text, err := ReadTextFile(filePath, label)
	if err != nil {
		return nil, err
	}
	var out any
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	if err := dec.Decode(&out); err != nil {
		return nil, Invalid("Invalid %s in %q: %v", label, filePath, err)
	}
	return out, nil
}

func WriteResult(content, outputPath string, force bool) error {
	if !strings.HasSuffix(content, "\n") {
		content += "\n"
	}
	if outputPath == "" {
		_, err := os.Stdout.WriteString(content)
		return err
	}
	resolved, err := filepath.Abs(outputPath)
	if err != nil {
		return Invalid("Cannot resolve output path %q: %v", outputPath, err)
	}
	if _, statErr := os.Stat(resolved); statErr == nil && !force {
		return Exists("Refusing to overwrite existing file %q; pass --force to replace it", outputPath)
	}
	if err := os.MkdirAll(filepath.Dir(resolved), 0o755); err != nil {
		return Invalid("Cannot create output directory: %v", err)
	}
	if err := os.WriteFile(resolved, []byte(content), 0o644); err != nil {
		return Invalid("Cannot write output file %q: %v", outputPath, err)
	}
	return nil
}

func RenderOutput(payload any, renderMarkdown func(any) string, flags Flags) error {
	var text string
	if flags.Format == "markdown" {
		text = renderMarkdown(payload)
	} else {
		var err error
		text, err = CanonicalJSON(payload)
		if err != nil {
			return Invalid("Cannot serialize JSON output: %v", err)
		}
	}
	return WriteResult(text, flags.Output, flags.Force)
}

func Run(handler func() (int, error), usage string) {
	code, err := handler()
	if err != nil {
		var cliErr *Error
		if errors.As(err, &cliErr) {
			fmt.Fprintf(os.Stderr, "Error: %s\n", cliErr.Message)
			if cliErr.ExitCode == ExitInvalid && usage != "" {
				fmt.Fprint(os.Stderr, "\nRun with --help for usage.\n")
			}
			os.Exit(cliErr.ExitCode)
		}
		fmt.Fprintf(os.Stderr, "Unexpected error: %v\n", err)
		os.Exit(ExitInvalid)
	}
	os.Exit(code)
}

// JSON helpers for strict typed extraction from decoded generic JSON values.

func AsObject(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

func AsSlice(v any) ([]any, bool) {
	s, ok := v.([]any)
	return s, ok
}

func AsString(v any) (string, bool) {
	s, ok := v.(string)
	return s, ok
}

func AsBool(v any) (bool, bool) {
	b, ok := v.(bool)
	return b, ok
}

func AsFloat(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		f, err := n.Float64()
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case float64:
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return 0, false
		}
		return n, true
	case int:
		return float64(n), true
	default:
		return 0, false
	}
}

func AsInt(v any) (int, bool) {
	switch n := v.(type) {
	case json.Number:
		if strings.ContainsAny(n.String(), ".eE") {
			f, err := n.Float64()
			if err != nil || math.Trunc(f) != f {
				return 0, false
			}
			return int(f), true
		}
		i64, err := n.Int64()
		if err != nil {
			return 0, false
		}
		return int(i64), true
	case int:
		return n, true
	case float64:
		if math.Trunc(n) != n || math.IsNaN(n) || math.IsInf(n, 0) {
			return 0, false
		}
		return int(n), true
	default:
		return 0, false
	}
}
