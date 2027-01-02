package api

import (
	"encoding/json"
	"regexp"
	"strings"
)

// Redaction masks secret values in commands, argv, env and free text before they leave /api or reach a log;
// the rules are the Node server's: .agents/notes/implemented/bug-fix/2027-01-01-api-redacts-command-secrets.md

const redacted = "[REDACTED]"

var secretWords = map[string]bool{
	"key": true, "apikey": true, "token": true, "secret": true, "password": true, "passwd": true, "pass": true, "pwd": true,
	"auth": true, "authorization": true, "credential": true, "credentials": true, "cookie": true, "bearer": true,
}

var (
	camelRE    = regexp.MustCompile(`([a-z0-9])([A-Z])`)
	wordSplitR = regexp.MustCompile(`[^a-z0-9]+`)
)

// isSecretName judges by the last word: --api-key, AQB_API_KEY, apiKey and X-Auth-Token are secret, --key-file and TOKEN_PATH are not
func isSecretName(name string) bool {
	n := camelRE.ReplaceAllString(strings.TrimLeft(name, "-"), "${1}_${2}")
	var words []string
	for _, w := range wordSplitR.Split(strings.ToLower(n), -1) {
		if w != "" {
			words = append(words, w)
		}
	}
	if len(words) == 0 || words[0] == "no" {
		return false
	}
	return secretWords[words[len(words)-1]]
}

var knownShapes = []*regexp.Regexp{
	regexp.MustCompile(`^(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}$`),
	regexp.MustCompile(`^(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}$`),
	regexp.MustCompile(`^xox[abposr]-[A-Za-z0-9-]{10,}$`),
	regexp.MustCompile(`^AKIA[0-9A-Z]{16}$`),
	regexp.MustCompile(`^AIza[0-9A-Za-z_-]{30,}$`),
	regexp.MustCompile(`^hxw_[0-9a-f]{16,}$`),
	regexp.MustCompile(`^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}$`),
}

var opaqueRE = regexp.MustCompile(`^[A-Za-z0-9_\-+=]{32,}$`)

// looksOpaque is a long token with digits and either mixed case or many digits; slugs and paths do not qualify
func looksOpaque(v string) bool {
	if !opaqueRE.MatchString(v) {
		return false
	}
	digits, lower, upper := 0, false, false
	for _, c := range v {
		switch {
		case c >= '0' && c <= '9':
			digits++
		case c >= 'a' && c <= 'z':
			lower = true
		case c >= 'A' && c <= 'Z':
			upper = true
		}
	}
	return (lower || upper) && digits > 0 && (digits >= 6 || (lower && upper))
}

func looksSecret(v string, opaque bool) bool {
	for _, r := range knownShapes {
		if r.MatchString(v) {
			return true
		}
	}
	return opaque && looksOpaque(v)
}

func mask(v string) string {
	if v == "" || v == redacted {
		return v
	}
	return redacted
}

var (
	urlPassRE  = regexp.MustCompile(`(?i)([a-z][a-z0-9+.-]*://[^\s/:@'"]+:)([^\s@/'"]+)@`)
	bearerRE   = regexp.MustCompile(`(?i)\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]{6,})`)
	jsonPairRE = regexp.MustCompile(`("([A-Za-z_][\w.-]*)"\s*:\s*")([^"]*)(")`)
	assignRE   = regexp.MustCompile(`(^|[\s'"(;&?])(-{0,2}[A-Za-z_][\w.-]*)=(?:"([^"]*)"|'([^']*)'|([^\s'"&;]*))`)
	flagRE     = regexp.MustCompile(`(^|\s)(--?[A-Za-z][\w.-]*)(\s+)(?:"([^"]*)"|'([^']*)'|([^\s'"-][^\s'"]*))`)
	tokenRE    = regexp.MustCompile("[^\\s'\"=:,;&?()<>`]+")
	flagHeadRE = regexp.MustCompile(`^--?[A-Za-z]`)
)

// replaceSubmatch calls fn with the submatches of every match, -1 offsets as absent, like JS replace callbacks
func replaceSubmatch(re *regexp.Regexp, s string, fn func(m []string, present []bool) string) string {
	var b strings.Builder
	last := 0
	for _, loc := range re.FindAllStringSubmatchIndex(s, -1) {
		b.WriteString(s[last:loc[0]])
		n := len(loc) / 2
		m, present := make([]string, n), make([]bool, n)
		for i := 0; i < n; i++ {
			if loc[2*i] >= 0 {
				m[i], present[i] = s[loc[2*i]:loc[2*i+1]], true
			}
		}
		b.WriteString(fn(m, present))
		last = loc[1]
	}
	b.WriteString(s[last:])
	return b.String()
}

func quotedValue(m []string, present []bool, first int) string {
	switch {
	case present[first]:
		return `"` + mask(m[first]) + `"`
	case present[first+1]:
		return `'` + mask(m[first+1]) + `'`
	}
	return mask(m[first+2])
}

func redactWith(s string, opaque bool) string {
	s = replaceSubmatch(urlPassRE, s, func(m []string, _ []bool) string { return m[1] + mask(m[2]) + "@" })
	s = replaceSubmatch(bearerRE, s, func(m []string, _ []bool) string { return m[1] + m[2] + mask(m[3]) })
	s = replaceSubmatch(jsonPairRE, s, func(m []string, _ []bool) string {
		if !isSecretName(m[2]) {
			return m[0]
		}
		return m[1] + mask(m[3]) + m[4]
	})
	s = replaceSubmatch(assignRE, s, func(m []string, p []bool) string {
		if !isSecretName(m[2]) {
			return m[0]
		}
		return m[1] + m[2] + "=" + quotedValue(m, p, 3)
	})
	s = replaceSubmatch(flagRE, s, func(m []string, p []bool) string {
		if !isSecretName(m[2]) {
			return m[0]
		}
		return m[1] + m[2] + m[3] + quotedValue(m, p, 4)
	})
	return tokenRE.ReplaceAllStringFunc(s, func(tok string) string {
		if looksSecret(tok, opaque) {
			return redacted
		}
		return tok
	})
}

// RedactCommand masks a shell command line: secret-named assignments and flags, URL passwords, Bearer values and token-shaped words
func RedactCommand(s string) string { return redactWith(s, true) }

// RedactMessage masks free text such as an event message or a log, minus the long-token guess that would also hide commit hashes
func RedactMessage(s string) string { return redactWith(s, false) }

func redactArgv(argv []string) []string {
	out := make([]string, len(argv))
	for i, a := range argv {
		if i > 0 {
			prev := argv[i-1]
			if flagHeadRE.MatchString(prev) && !strings.Contains(prev, "=") && isSecretName(prev) && !strings.HasPrefix(a, "-") {
				out[i] = mask(a)
				continue
			}
		}
		out[i] = RedactCommand(a)
	}
	return out
}

func redactEnvValue(name, v string) string {
	if isSecretName(name) || looksSecret(v, true) {
		return mask(v)
	}
	return RedactCommand(v)
}

var (
	commandKeys = map[string]bool{"startCommand": true, "preStart": true, "command": true, "cmdline": true}
	textKeys    = map[string]bool{"recentLog": true, "message": true, "content": true, "logTail": true}
	argvKeys    = map[string]bool{"args": true, "exec": true}
	envKeys     = map[string]bool{"env": true}
)

func stringSlice(v any) ([]string, bool) {
	arr, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, len(arr))
	for i, x := range arr {
		s, ok := x.(string)
		if !ok {
			return nil, false
		}
		out[i] = s
	}
	return out, true
}

func stringMap(v any) (map[string]string, bool) {
	obj, ok := v.(map[string]any)
	if !ok {
		return nil, false
	}
	out := make(map[string]string, len(obj))
	for k, x := range obj {
		s, ok := x.(string)
		if !ok {
			return nil, false
		}
		out[k] = s
	}
	return out, true
}

func walkRedact(v any, key string) any {
	switch t := v.(type) {
	case string:
		if commandKeys[key] {
			return RedactCommand(t)
		}
		if textKeys[key] {
			return RedactMessage(t)
		}
		return t
	case []any:
		if argvKeys[key] {
			if ss, ok := stringSlice(t); ok {
				out := make([]any, len(ss))
				for i, s := range redactArgv(ss) {
					out[i] = s
				}
				return out
			}
		}
		for i, x := range t {
			t[i] = walkRedact(x, "")
		}
		return t
	case map[string]any:
		if envKeys[key] {
			if sm, ok := stringMap(t); ok {
				for k, s := range sm {
					t[k] = redactEnvValue(k, s)
				}
				return t
			}
		}
		for k, x := range t {
			t[k] = walkRedact(x, k)
		}
		return t
	}
	return v
}

// RedactPayload renders v as JSON with command, argv, env and text fields redacted wherever they sit
func RedactPayload(v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var tree any
	d := json.NewDecoder(strings.NewReader(string(b)))
	d.UseNumber()
	if err := d.Decode(&tree); err != nil {
		return nil, err
	}
	return json.Marshal(walkRedact(tree, ""))
}
