package units

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	quickTimeout = 10 * time.Second
	// jobTimeout bounds start and stop jobs; a unit's own TimeoutStopSec can be longer, so the call may return first
	jobTimeout = 90 * time.Second
)

// Systemd drives the calling user's manager with systemctl, systemd-run and journalctl, one short exec per call
type Systemd struct{}

func run(ctx context.Context, timeout time.Duration, argv ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	if err != nil {
		msg := strings.TrimSpace(errb.String())
		if i := strings.LastIndexByte(msg, '\n'); i >= 0 {
			msg = msg[i+1:]
		}
		if msg == "" {
			msg = err.Error()
		}
		if strings.Contains(msg, "Failed to connect to bus") || strings.Contains(msg, "No medium found") {
			return out.String(), fmt.Errorf("%w: %s", ErrUnavailable, msg)
		}
		return out.String(), fmt.Errorf("%s: %s", strings.Join(argv[:min(3, len(argv))], " "), msg)
	}
	return out.String(), nil
}

var versionRE = regexp.MustCompile(`^systemd (\d+)`)

func (Systemd) Version(ctx context.Context) (int, error) {
	out, err := run(ctx, quickTimeout, "systemctl", "--user", "--version")
	if err != nil {
		return 0, err
	}
	m := versionRE.FindStringSubmatch(out)
	if m == nil {
		return 0, errors.New("systemctl --version: unrecognized output")
	}
	return strconv.Atoi(m[1])
}

func (Systemd) Show(ctx context.Context, names ...string) ([]Status, error) {
	if len(names) == 0 {
		return nil, nil
	}
	argv := append([]string{"systemctl", "--user", "show", "--no-pager", "--timestamp=unix",
		"--property=" + strings.Join(ShowProperties, ",")}, "--")
	out, err := run(ctx, quickTimeout, append(argv, names...)...)
	if err != nil {
		return nil, err
	}
	got := ParseShow(out)
	if len(got) != len(names) {
		return nil, fmt.Errorf("systemctl show: asked for %d units, got %d", len(names), len(got))
	}
	return got, nil
}

func (s Systemd) StartTransient(ctx context.Context, t Transient) error {
	v, err := s.Version(ctx)
	if err != nil {
		return err
	}
	_, err = run(ctx, jobTimeout, t.Args(v)...)
	return err
}

func (Systemd) Start(ctx context.Context, unit string) error {
	_, err := run(ctx, jobTimeout, "systemctl", "--user", "start", "--", unit)
	return err
}

// Stop treats a unit systemd no longer knows as stopped
func (Systemd) Stop(ctx context.Context, unit string) error {
	_, err := run(ctx, jobTimeout, "systemctl", "--user", "stop", "--", unit)
	if err != nil && strings.Contains(err.Error(), "not loaded") {
		return nil
	}
	return err
}

func (Systemd) Restart(ctx context.Context, unit string) error {
	_, err := run(ctx, jobTimeout, "systemctl", "--user", "restart", "--", unit)
	return err
}

func (Systemd) Kill(ctx context.Context, unit, signal string) error {
	_, err := run(ctx, quickTimeout, "systemctl", "--user", "kill", "--signal="+signal, "--", unit)
	return err
}

// ResetFailed ignores a unit that is not failed or not loaded
func (Systemd) ResetFailed(ctx context.Context, unit string) error {
	_, err := run(ctx, quickTimeout, "systemctl", "--user", "reset-failed", "--", unit)
	if err != nil && (strings.Contains(err.Error(), "not loaded") || strings.Contains(err.Error(), "not failed")) {
		return nil
	}
	return err
}

func (Systemd) Journal(ctx context.Context, unit string, lines int) ([]string, error) {
	out, err := run(ctx, quickTimeout, "journalctl", "--user", "--no-pager", "-o", "short-iso", "-n", strconv.Itoa(lines), "-u", unit)
	if err != nil {
		return nil, err
	}
	var keep []string
	for _, l := range strings.Split(out, "\n") {
		if l != "" && !strings.HasPrefix(l, "-- ") {
			keep = append(keep, l)
		}
	}
	return keep, nil
}

// Run waits for the job; a context that ends first stops the job's unit, so no build outlives its caller
func (Systemd) Run(ctx context.Context, j Job) (JobResult, error) {
	argv := j.Args()
	cmd := exec.Command(argv[0], argv[1:]...)
	var out tailBuffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Start(); err != nil {
		return JobResult{}, err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var err error
	select {
	case err = <-done:
	case <-ctx.Done():
		stopCtx, cancel := context.WithTimeout(context.Background(), quickTimeout)
		_, _ = run(stopCtx, quickTimeout, "systemctl", "--user", "stop", "--", j.Unit)
		cancel()
		<-done
		return JobResult{Code: -1, Output: out.String()}, ctx.Err()
	}
	res := JobResult{Output: out.String()}
	var exit *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &exit):
		res.Code = exit.ExitCode()
		if strings.Contains(res.Output, "Failed to connect to bus") {
			return res, ErrUnavailable
		}
	default:
		return res, err
	}
	return res, nil
}

// tailBuffer keeps the last jobOutputMax bytes written to it
type tailBuffer struct{ b []byte }

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if over := len(t.b) - jobOutputMax; over > 0 {
		t.b = t.b[over:]
	}
	return len(p), nil
}

func (t *tailBuffer) String() string { return string(t.b) }
