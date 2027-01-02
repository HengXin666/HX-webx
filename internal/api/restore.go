package api

import (
	"encoding/json"
	"fmt"
	"strings"
)

// errRedacted refuses a write that carries a placeholder it did not read back unchanged
type errRedacted struct{ field string }

func (e errRedacted) Error() string {
	return fmt.Sprintf("%s 含 %s 占位符但不是原样读回的值; 改这一项就整段重填真实内容", e.field, redacted)
}

func sameJSON(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

func join(path, key string) string {
	if path == "" {
		return key
	}
	return path + "." + key
}

// restoreRedacted gives back the stored value for every field a write carries exactly as the redacted read showed it,
// so an edit form can send back what it read; a placeholder anywhere else is refused
func restoreRedacted(incoming, stored any, key, path string) (any, error) {
	switch in := incoming.(type) {
	case string:
		if !strings.Contains(in, redacted) || !(commandKeys[key] || textKeys[key]) {
			return in, nil
		}
		if s, ok := stored.(string); ok {
			view := RedactMessage(s)
			if commandKeys[key] {
				view = RedactCommand(s)
			}
			if view == in {
				return s, nil
			}
		}
		return nil, errRedacted{path}
	case []any:
		if ss, ok := stringSlice(in); ok && argvKeys[key] {
			hit := false
			for _, s := range ss {
				hit = hit || strings.Contains(s, redacted)
			}
			if !hit {
				return in, nil
			}
			if prev, ok := stringSlice(stored); ok && sameJSON(redactArgv(prev), ss) {
				return stored, nil
			}
			return nil, errRedacted{path}
		}
		prev, _ := stored.([]any)
		for i, x := range in {
			var old any
			if i < len(prev) {
				old = prev[i]
			}
			r, err := restoreRedacted(x, old, "", fmt.Sprintf("%s[%d]", path, i))
			if err != nil {
				return nil, err
			}
			in[i] = r
		}
		return in, nil
	case map[string]any:
		prev, _ := stored.(map[string]any)
		if sm, ok := stringMap(in); ok && envKeys[key] {
			for k, v := range sm {
				if !strings.Contains(v, redacted) {
					continue
				}
				old, ok := prev[k].(string)
				if !ok || redactEnvValue(k, old) != v {
					return nil, errRedacted{join(path, k)}
				}
				in[k] = old
			}
			return in, nil
		}
		for k, x := range in {
			r, err := restoreRedacted(x, prev[k], k, join(path, k))
			if err != nil {
				return nil, err
			}
			in[k] = r
		}
		return in, nil
	}
	return incoming, nil
}
