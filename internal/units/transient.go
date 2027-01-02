package units

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"time"
)

// RestartPolicy is systemd's Restart=
type RestartPolicy string

const (
	RestartNo        RestartPolicy = "no"
	RestartOnFailure RestartPolicy = "on-failure"
	RestartAlways    RestartPolicy = "always"
)

// Backoff is how systemd itself restarts a crashed unit, with or without the daemon
type Backoff struct {
	Policy RestartPolicy
	// Delay is RestartSec; with Steps > 0 it grows to MaxDelay over Steps restarts
	Delay    time.Duration
	Steps    int
	MaxDelay time.Duration
	// LimitInterval 0 means systemd never gives up
	LimitInterval time.Duration
	LimitBurst    int
}

// Transient is a unit created with systemd-run; it lives until stopped, never needs a unit file or daemon-reload
type Transient struct {
	Unit        string
	Slice       string
	Description string
	// Exec and PreExec are argv; PreExec runs before every start, automatic restarts included
	Exec    []string
	PreExec []string
	Workdir string
	Env     map[string]string
	Backoff Backoff
	// TimeoutStart covers PreExec; TimeoutStop is how long SIGTERM gets before SIGKILL to the whole cgroup
	TimeoutStart time.Duration
	TimeoutStop  time.Duration
	// RemainAfterExit keeps the unit and its cgroup active after a main process that forks into the background exits 0
	RemainAfterExit bool
	// SkipPreExec creates the unit without PreExec, for a start whose build already ran; the spec hash still covers PreExec
	SkipPreExec bool
}

// restartStepsSince is the first systemd with RestartSteps= and RestartMaxDelaySec=
const restartStepsSince = 254

// Args renders the systemd-run argv for a manager of the given version
func (t Transient) Args(version int) []string {
	args := []string{"systemd-run", "--user", "--quiet", "--unit=" + t.Unit}
	args = append(args, t.properties(version)...)
	args = append(args, "--setenv="+SpecEnv+"="+t.Hash())
	for _, k := range sortedKeys(t.Env) {
		args = append(args, "--setenv="+k+"="+t.Env[k])
	}
	if t.Workdir != "" {
		args = append(args, "--working-directory="+t.Workdir)
	}
	return append(append(args, "--"), t.Exec...)
}

func (t Transient) properties(version int) []string {
	b := t.Backoff
	p := []string{
		"--slice=" + t.Slice,
		"--description=" + t.Description,
		"--property=Type=exec",
		"--property=KillMode=control-group",
		"--property=Restart=" + string(b.Policy),
		"--property=RestartSec=" + seconds(b.Delay),
	}
	if b.Steps > 0 && version >= restartStepsSince {
		p = append(p, fmt.Sprintf("--property=RestartSteps=%d", b.Steps), "--property=RestartMaxDelaySec="+seconds(b.MaxDelay))
	}
	p = append(p, "--property=StartLimitIntervalSec="+seconds(b.LimitInterval))
	if b.LimitInterval > 0 {
		p = append(p, fmt.Sprintf("--property=StartLimitBurst=%d", b.LimitBurst))
	}
	if t.TimeoutStart > 0 {
		p = append(p, "--property=TimeoutStartSec="+seconds(t.TimeoutStart))
	}
	if t.TimeoutStop > 0 {
		p = append(p, "--property=TimeoutStopSec="+seconds(t.TimeoutStop))
	}
	if t.RemainAfterExit {
		p = append(p, "--property=RemainAfterExit=yes")
	}
	if len(t.PreExec) > 0 && !t.SkipPreExec {
		p = append(p, "--property=ExecStartPre=:"+quoteArgv(t.PreExec))
	}
	return append(p, "--property=SyslogIdentifier="+strings.TrimSuffix(t.Unit, ".service"))
}

// Hash identifies what the unit was created from, version independent
func (t Transient) Hash() string {
	t.SkipPreExec = false
	h := sha256.New()
	for _, part := range append(append(t.properties(restartStepsSince), t.Exec...), t.Workdir) {
		h.Write([]byte(part))
		h.Write([]byte{0})
	}
	for _, k := range sortedKeys(t.Env) {
		fmt.Fprintf(h, "%s=%s\x00", k, t.Env[k])
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func seconds(d time.Duration) string {
	if d%time.Second == 0 {
		return fmt.Sprintf("%ds", int64(d/time.Second))
	}
	return fmt.Sprintf("%dms", d.Milliseconds())
}

// quoteArgv writes argv in systemd's command-line syntax, each word double quoted; the ":" prefix above turns off $ expansion
func quoteArgv(argv []string) string {
	q := make([]string, len(argv))
	r := strings.NewReplacer(`\`, `\\`, `"`, `\"`)
	for i, a := range argv {
		q[i] = `"` + r.Replace(a) + `"`
	}
	return strings.Join(q, " ")
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// Job is a one-shot command run in its own transient unit, waited for, its output piped back
type Job struct {
	Unit    string
	Slice   string
	Exec    []string
	Workdir string
	Env     map[string]string
	Timeout time.Duration
}

// JobResult is how a job ended; Output is its combined output, at most the last jobOutputMax bytes
type JobResult struct {
	Code   int
	Output string
}

const jobOutputMax = 64 << 10

// Args renders the systemd-run argv that runs the job and waits for it
func (j Job) Args() []string {
	args := []string{"systemd-run", "--user", "--quiet", "--wait", "--pipe", "--collect", "--unit=" + j.Unit,
		"--slice=" + j.Slice, "--property=KillMode=control-group"}
	if j.Timeout > 0 {
		args = append(args, "--property=RuntimeMaxSec="+seconds(j.Timeout))
	}
	for _, k := range sortedKeys(j.Env) {
		args = append(args, "--setenv="+k+"="+j.Env[k])
	}
	if j.Workdir != "" {
		args = append(args, "--working-directory="+j.Workdir)
	}
	return append(append(args, "--"), j.Exec...)
}
