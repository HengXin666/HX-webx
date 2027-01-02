package appmgr

import (
	"regexp"
	"strings"
)

var fieldCodeRE = regexp.MustCompile(`^%[a-zA-Z]$`)

// splitExec turns a desktop Exec or unit ExecStart value into argv: quotes honoured, field codes (%f, %U ...) dropped
func splitExec(value string) []string {
	var out []string
	var cur strings.Builder
	quoted, had := false, false
	for i := 0; i < len(value); i++ {
		c := value[i]
		switch {
		case c == '"':
			quoted, had = !quoted, true
		case c == '\\' && quoted && i+1 < len(value):
			i++
			cur.WriteByte(value[i])
		case (c == ' ' || c == '\t') && !quoted:
			if had || cur.Len() > 0 {
				out = append(out, cur.String())
			}
			cur.Reset()
			had = false
		default:
			cur.WriteByte(c)
		}
	}
	if had || cur.Len() > 0 {
		out = append(out, cur.String())
	}
	res := out[:0]
	for _, a := range out {
		if !fieldCodeRE.MatchString(a) {
			res = append(res, strings.ReplaceAll(a, "%%", "%"))
		}
	}
	return res
}

// parseDesktop reads the [Desktop Entry] group's keys
func parseDesktop(text string) map[string]string {
	out := map[string]string{}
	inMain := false
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		if strings.HasPrefix(line, "[") {
			inMain = line == "[Desktop Entry]"
			continue
		}
		if !inMain || strings.HasPrefix(line, "#") {
			continue
		}
		if k, v, ok := strings.Cut(line, "="); ok && k != "" {
			out[strings.TrimSpace(k)] = strings.TrimSpace(v)
		}
	}
	return out
}

// parseUnit reads the keys a unit file's tidy report needs: Description, ExecStart (prefix chars stripped), Type and BusName
func parseUnit(text string) map[string]string {
	out := map[string]string{}
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch k = strings.TrimSpace(k); k {
		case "Description", "Type", "BusName":
			out[k] = strings.TrimSpace(v)
		case "ExecStart":
			if _, seen := out[k]; !seen {
				out[k] = strings.TrimLeft(strings.TrimSpace(v), "-@:+!")
			}
		}
	}
	return out
}
