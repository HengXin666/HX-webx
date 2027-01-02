// Package rawjson reads untrusted JSON objects field by field; errors name fields, never values
package rawjson

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
)

// Object is one JSON object with its members left undecoded
type Object map[string]json.RawMessage

// ParseObject fails unless raw is a JSON object
func ParseObject(raw []byte) (Object, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil, errors.New("not a JSON object")
	}
	var o Object
	if err := json.Unmarshal(trimmed, &o); err != nil {
		return nil, errors.New("not a JSON object")
	}
	return o, nil
}

func (o Object) present(key string) bool {
	v, ok := o[key]
	return ok && !bytes.Equal(bytes.TrimSpace(v), []byte("null"))
}

// Has reports a member that is present and not null
func (o Object) Has(key string) bool { return o.present(key) }

// String is "" when the member is absent or null
func (o Object) String(key string) (string, error) {
	if !o.present(key) {
		return "", nil
	}
	var s string
	if err := json.Unmarshal(o[key], &s); err != nil {
		return "", fmt.Errorf("%s must be a string", key)
	}
	return s, nil
}

// Bool is false when the member is absent or null
func (o Object) Bool(key string) (bool, error) {
	if !o.present(key) {
		return false, nil
	}
	var b bool
	if err := json.Unmarshal(o[key], &b); err != nil {
		return false, fmt.Errorf("%s must be a boolean", key)
	}
	return b, nil
}

// Int reads an integral JSON number; ok is false when absent or null
func (o Object) Int(key string) (n int64, ok bool, err error) {
	if !o.present(key) {
		return 0, false, nil
	}
	var f float64
	if err := json.Unmarshal(o[key], &f); err != nil || f != math.Trunc(f) || math.Abs(f) > 1<<53 {
		return 0, false, fmt.Errorf("%s must be an integer", key)
	}
	return int64(f), true, nil
}

// Object reads a nested object; nil when absent or null
func (o Object) Object(key string) (Object, error) {
	if !o.present(key) {
		return nil, nil
	}
	sub, err := ParseObject(o[key])
	if err != nil {
		return nil, fmt.Errorf("%s must be an object", key)
	}
	return sub, nil
}

// Array reads a JSON array; nil when absent or null
func (o Object) Array(key string) ([]json.RawMessage, error) {
	if !o.present(key) {
		return nil, nil
	}
	var a []json.RawMessage
	if err := json.Unmarshal(o[key], &a); err != nil {
		return nil, fmt.Errorf("%s must be an array", key)
	}
	return a, nil
}

// StringMap reads an object whose values are all strings
func (o Object) StringMap(key string) (map[string]string, error) {
	if !o.present(key) {
		return nil, nil
	}
	var m map[string]string
	if err := json.Unmarshal(o[key], &m); err != nil {
		return nil, fmt.Errorf("%s must be an object of strings", key)
	}
	return m, nil
}

// Extra keeps the members not in known, so a later version can write them back; nil when none
func (o Object) Extra(known ...string) json.RawMessage {
	skip := make(map[string]bool, len(known))
	for _, k := range known {
		skip[k] = true
	}
	rest := map[string]json.RawMessage{}
	for k, v := range o {
		if !skip[k] {
			rest[k] = v
		}
	}
	if len(rest) == 0 {
		return nil
	}
	out, _ := json.Marshal(rest)
	return out
}

// Keys lists member names in order, for stable messages
func (o Object) Keys() []string {
	keys := make([]string, 0, len(o))
	for k := range o {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
