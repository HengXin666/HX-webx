package units

import (
	"strconv"
	"strings"
	"time"
)

// ShowProperties is what Show asks systemctl for
var ShowProperties = []string{
	"Id", "LoadState", "ActiveState", "SubState", "Result", "MainPID", "NRestarts", "ExecMainStatus",
	"MemoryCurrent", "CPUUsageNSec", "TasksCurrent", "ActiveEnterTimestamp", "Slice", "Environment", "NeedDaemonReload",
}

// SpecEnv is the variable a transient unit carries its spec hash in, so a changed declaration shows as stale
const SpecEnv = "HX_WEBX_SPEC"

// ParseShow reads `systemctl show` output: key=value lines, one blank-line separated block per unit
func ParseShow(text string) []Status {
	var out []Status
	for _, block := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n\n") {
		kv := map[string]string{}
		for _, line := range strings.Split(block, "\n") {
			if k, v, ok := strings.Cut(line, "="); ok {
				kv[k] = v
			}
		}
		if kv["Id"] == "" {
			continue
		}
		st := Status{
			Unit:           kv["Id"],
			Loaded:         kv["LoadState"] == "loaded",
			Active:         ActiveState(kv["ActiveState"]),
			Sub:            kv["SubState"],
			Result:         kv["Result"],
			MainPID:        atoi(kv["MainPID"]),
			NRestarts:      atoi(kv["NRestarts"]),
			ExecMainStatus: atoi(kv["ExecMainStatus"]),
			MemoryBytes:    counter(kv["MemoryCurrent"]),
			CPUNanos:       counter(kv["CPUUsageNSec"]),
			Tasks:          counter(kv["TasksCurrent"]),
			Since:          timestamp(kv["ActiveEnterTimestamp"]),
			Slice:          kv["Slice"],
			SpecHash:       envValue(kv["Environment"], SpecEnv),
			NeedReload:     kv["NeedDaemonReload"] == "yes",
		}
		if st.Active == "" {
			st.Active = Inactive
		}
		out = append(out, st)
	}
	return out
}

func atoi(s string) int {
	n, _ := strconv.Atoi(strings.TrimSpace(s))
	return n
}

// counter reads a uint64 that systemd prints as [not set] or UINT64_MAX when unknown
func counter(s string) *uint64 {
	n, err := strconv.ParseUint(strings.TrimSpace(s), 10, 64)
	if err != nil || n == ^uint64(0) {
		return nil
	}
	return &n
}

// timestamp reads the @<unix seconds> form `--timestamp=unix` prints; anything else is unknown
func timestamp(s string) time.Time {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "@") {
		return time.Time{}
	}
	n, err := strconv.ParseInt(s[1:], 10, 64)
	if err != nil || n <= 0 {
		return time.Time{}
	}
	return time.Unix(n, 0)
}

func envValue(env, key string) string {
	for _, f := range strings.Fields(env) {
		f = strings.Trim(f, `"`)
		if v, ok := strings.CutPrefix(f, key+"="); ok {
			return v
		}
	}
	return ""
}
