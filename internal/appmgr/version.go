package appmgr

import (
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

var (
	archRE    = regexp.MustCompile(`(?i)[-_](x86_64|amd64|aarch64|arm64)$`)
	versionRE = regexp.MustCompile(`(?i)[-_]v?\d+(\.\d+)*([-_.]\w+)*$`)
	tokenRE   = regexp.MustCompile(`\d+|[A-Za-z]+`)
)

// SplitAppImage turns HX-MiteMite-0.3.0-r42-x86_64.AppImage into HX-MiteMite and 0.3.0-r42; HX-MiteMite.AppImage has no version
func SplitAppImage(file string) (name, version string) {
	s := filepath.Base(file)
	if i := len(s) - len(".AppImage"); i > 0 && strings.EqualFold(s[i:], ".AppImage") {
		s = s[:i]
	}
	s = archRE.ReplaceAllString(s, "")
	if loc := versionRE.FindStringIndex(s); loc != nil && loc[0] > 0 {
		return s[:loc[0]], strings.TrimLeft(s[loc[0]+1:], "vV")
	}
	return s, ""
}

// baseKey is the name every source of one app reduces to: HX-MiteMite, hx-mitemite.desktop and hx-mitemite.service meet at hx-mitemite
func baseKey(s string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimSuffix(s, ".service"), ".desktop"))
}

// isPre marks a token that sorts before the release it qualifies, as in 1.0.0-rc1 < 1.0.0
func isPre(tok string) bool {
	switch strings.ToLower(tok) {
	case "alpha", "a", "beta", "b", "rc", "pre", "dev", "preview":
		return true
	}
	return false
}

// CompareVersions orders release versions: numbers numerically, 0.3.0-r42 < 0.3.0-r43, 1.0.0-rc1 < 1.0.0 < 1.0.0-r1; a leading v is ignored
func CompareVersions(a, b string) int {
	ta := tokenRE.FindAllString(strings.TrimLeft(a, "vV"), -1)
	tb := tokenRE.FindAllString(strings.TrimLeft(b, "vV"), -1)
	for i := 0; i < len(ta) || i < len(tb); i++ {
		switch {
		case i >= len(ta):
			if isPre(tb[i]) {
				return 1
			}
			return -1
		case i >= len(tb):
			if isPre(ta[i]) {
				return -1
			}
			return 1
		}
		if c := compareToken(ta[i], tb[i]); c != 0 {
			return c
		}
	}
	return 0
}

func compareToken(a, b string) int {
	na, errA := strconv.ParseUint(a, 10, 64)
	nb, errB := strconv.ParseUint(b, 10, 64)
	switch {
	case errA == nil && errB == nil:
		switch {
		case na < nb:
			return -1
		case na > nb:
			return 1
		}
		return 0
	case errA == nil:
		return 1
	case errB == nil:
		return -1
	}
	return strings.Compare(strings.ToLower(a), strings.ToLower(b))
}
