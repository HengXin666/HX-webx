package lifecycle

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/alert"
	"github.com/HengXin666/HX-webx/internal/store"
)

// Upgrader swaps the daemon's binary and undoes the swap when the new one does not come up; managed units are never touched,
// and the socket unit keeps the listeners, so clients wait in the backlog instead of being refused
type Upgrader struct {
	Paths Paths
	Ctl   Systemctl
	// Exec runs a binary and returns its stdout; nil runs it for real
	Exec func(ctx context.Context, bin string, args ...string) (string, error)
	Out  io.Writer
	// ReadyTimeout bounds the wait for READY after a restart
	ReadyTimeout time.Duration
	// Probation is how long a ready new version is watched for a crash or restart before the upgrade commits
	Probation time.Duration
	Poll      time.Duration
	Now       func() time.Time
	// Notify makes a rollback loud on the desktop when it happens; nil uses notify-send
	Notify func(ctx context.Context, title, body string)
}

// RecoverWindow is how long after a switch a failing daemon is blamed on the upgrade and rolled back by the recover unit
const RecoverWindow = 15 * time.Minute

var versionRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$`)

func (u *Upgrader) defaults() {
	if u.Ctl == nil {
		u.Ctl = UserSystemctl{}
	}
	if u.Exec == nil {
		u.Exec = execBinary
	}
	if u.Out == nil {
		u.Out = io.Discard
	}
	if u.ReadyTimeout == 0 {
		u.ReadyTimeout = 60 * time.Second
	}
	if u.Poll == 0 {
		u.Poll = 500 * time.Millisecond
	}
	if u.Now == nil {
		u.Now = time.Now
	}
	if u.Notify == nil {
		u.Notify = func(ctx context.Context, title, body string) {
			_ = alert.NotifySend{}.Send(ctx, title, body, "critical")
		}
	}
}

func execBinary(ctx context.Context, bin string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, bin, args...).Output()
	if err != nil {
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			return string(out), fmt.Errorf("%s %s: %v: %s", filepath.Base(bin), strings.Join(args, " "), err, strings.TrimSpace(string(ee.Stderr)+" "+string(out)))
		}
		return string(out), err
	}
	return string(out), nil
}

// step prints one line and spools it as an event for the daemon's event log
func (u *Upgrader) step(level, typ, msg string, detail map[string]any) {
	fmt.Fprintf(u.Out, "%s %s\n", typ, msg)
	if err := Record(u.Paths, level, typ, msg, detail); err != nil {
		fmt.Fprintf(u.Out, "warning: spool event: %v\n", err)
	}
}

// Upgrade installs the release at from (a bare binary or a .tar.gz with hx-webxd and web/, as a file or an http(s) URL) and switches the daemon to it
func (u *Upgrader) Upgrade(ctx context.Context, from, sha string) error {
	u.defaults()
	unlock, err := lockUpgrades(u.Paths)
	if err != nil {
		return err
	}
	defer unlock()
	cur := linkVersion(u.Paths.Current())
	if cur == "" {
		return fmt.Errorf("%s is not a link to a version; install with install.sh first", u.Paths.Current())
	}
	if Stopped(u.Paths) {
		return errors.New("the daemon was quit; run hx-webxd start first, then upgrade")
	}
	ver, staged, err := u.stage(ctx, from, sha)
	if staged != "" {
		defer os.RemoveAll(staged)
	}
	if err != nil {
		u.step("error", "lifecycle.upgrade_refused", err.Error(), map[string]any{"from": cur})
		return err
	}
	if ver == cur {
		return fmt.Errorf("already running %s", ver)
	}
	u.step("info", "lifecycle.upgrade_started", fmt.Sprintf("upgrading %s -> %s", cur, ver), map[string]any{"from": cur, "to": ver})
	if out, err := u.Exec(ctx, filepath.Join(staged, Binary), "check", "--data-dir", u.Paths.DataDir); err != nil {
		u.step("error", "lifecycle.upgrade_refused", "preflight check of "+ver+" failed; nothing changed", map[string]any{"to": ver, "output": trim(out + err.Error())})
		return fmt.Errorf("preflight: %w", err)
	}
	u.step("info", "lifecycle.upgrade_step", "preflight check passed", map[string]any{"to": ver})
	dst := u.Paths.Version(ver)
	if err := os.RemoveAll(dst); err != nil {
		return err
	}
	if err := os.Rename(staged, dst); err != nil {
		return err
	}
	snap, schema, err := store.SnapshotForUpgrade(ctx, u.Paths.DataDir, cur+"-to-"+ver)
	if err != nil {
		u.step("error", "lifecycle.upgrade_refused", "database snapshot failed; nothing switched", map[string]any{"to": ver, "error": err.Error()})
		return err
	}
	u.step("info", "lifecycle.upgrade_step", "database snapshot taken", map[string]any{"snapshot": snap, "schema": schema})
	rec := UpgradeRecord{From: cur, To: ver, FromSchema: schema, Snapshot: snap, Phase: PhaseSwitched, SwitchedAt: u.Now().UnixMilli()}
	if err := writeRecord(u.Paths, rec); err != nil {
		return err
	}
	before, err := show(ctx, u.Ctl, UnitService)
	if err != nil {
		return err
	}
	if err := u.switchTo(ver, cur); err != nil {
		return err
	}
	u.step("info", "lifecycle.upgrade_step", "current now points at "+ver+"; restarting hx-webxd.service only", map[string]any{"to": ver})
	if err := u.restart(ctx); err != nil {
		return u.fail(ctx, rec, "restart: "+err.Error())
	}
	if err := u.waitReady(ctx, before.InvocationID, ver); err != nil {
		return u.fail(ctx, rec, err.Error())
	}
	u.step("info", "lifecycle.upgrade_step", ver+" is ready; watching it for "+u.Probation.String(), nil)
	if err := u.probation(ctx); err != nil {
		return u.fail(ctx, rec, err.Error())
	}
	rec.Phase, rec.CommittedAt = PhaseCommitted, u.Now().UnixMilli()
	if err := writeRecord(u.Paths, rec); err != nil {
		return err
	}
	u.prune()
	u.step("info", "lifecycle.upgraded", fmt.Sprintf("upgraded %s -> %s", cur, ver), map[string]any{"from": cur, "to": ver})
	return nil
}

// stage downloads into a hidden directory under versions/ (same filesystem as the final rename) and asks the binary its version
func (u *Upgrader) stage(ctx context.Context, from, sha string) (string, string, error) {
	if err := os.MkdirAll(u.Paths.Versions(), 0o755); err != nil {
		return "", "", err
	}
	dir, err := os.MkdirTemp(u.Paths.Versions(), ".staging-")
	if err != nil {
		return "", "", err
	}
	if err := os.Chmod(dir, 0o755); err != nil {
		return "", dir, err
	}
	bin := filepath.Join(dir, Binary)
	dl := filepath.Join(dir, ".download")
	if err := fetch(ctx, from, dl, sha); err != nil {
		return "", dir, err
	}
	archive, err := isArchive(dl)
	if err != nil {
		return "", dir, err
	}
	if archive {
		err = unpack(dl, dir)
		os.Remove(dl)
	} else {
		err = os.Rename(dl, bin)
	}
	if err != nil {
		return "", dir, err
	}
	if fi, err := os.Stat(bin); err != nil || !fi.Mode().IsRegular() {
		return "", dir, fmt.Errorf("%s holds no %s", from, Binary)
	}
	out, err := u.Exec(ctx, bin, "version")
	if err != nil {
		return "", dir, fmt.Errorf("new binary does not run: %w", err)
	}
	ver := strings.TrimSpace(out)
	if !versionRE.MatchString(ver) {
		return "", dir, fmt.Errorf("new binary reports version %q, not a usable directory name", ver)
	}
	return ver, dir, nil
}

// switchTo makes previous point at the version being left, then current at the new one
func (u *Upgrader) switchTo(ver, leaving string) error {
	if err := setLink(u.Paths.Previous(), filepath.Join("versions", leaving)); err != nil {
		return err
	}
	return setLink(u.Paths.Current(), filepath.Join("versions", ver))
}

// restart clears a start-limit failure (an upgrade out of safe mode) and restarts the daemon without waiting on the job
func (u *Upgrader) restart(ctx context.Context) error {
	_, _ = u.Ctl.Run(ctx, "reset-failed", "--", UnitService)
	if _, err := u.Ctl.Run(ctx, "start", "--no-block", "--", UnitSocket); err != nil {
		return err
	}
	_, err := u.Ctl.Run(ctx, "restart", "--no-block", "--", UnitService)
	return err
}

// waitReady waits for a new invocation of the unit that reports ver as ready
func (u *Upgrader) waitReady(ctx context.Context, oldInvocation, ver string) error {
	deadline := u.Now().Add(u.ReadyTimeout)
	want := ReadyStatus(ver, false)
	var last UnitState
	for {
		s, err := show(ctx, u.Ctl, UnitService)
		if err == nil {
			last = s
			if s.Active == "active" && s.InvocationID != oldInvocation && s.StatusText == want {
				return nil
			}
		}
		if !u.Now().Before(deadline) {
			return fmt.Errorf("%s not ready within %s (state %s/%s, restarts %d, status %q)", ver, u.ReadyTimeout, last.Active, last.Sub, last.NRestarts, last.StatusText)
		}
		if err := u.sleep(ctx); err != nil {
			return err
		}
	}
}

// probation fails when the ready daemon leaves active, restarts or changes process before the window ends
func (u *Upgrader) probation(ctx context.Context) error {
	start, err := show(ctx, u.Ctl, UnitService)
	if err != nil {
		return err
	}
	end := u.Now().Add(u.Probation)
	for u.Now().Before(end) {
		if err := u.sleep(ctx); err != nil {
			return err
		}
		s, err := show(ctx, u.Ctl, UnitService)
		if err != nil {
			continue
		}
		if s.Active != "active" || s.InvocationID != start.InvocationID || s.NRestarts > start.NRestarts || s.MainPID != start.MainPID {
			return fmt.Errorf("new version failed during probation (state %s/%s, restarts %d)", s.Active, s.Sub, s.NRestarts)
		}
	}
	return nil
}

func (u *Upgrader) sleep(ctx context.Context) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(u.Poll):
		return nil
	}
}

// prune keeps the versions current and previous point at and removes the rest, stale staging dirs included
func (u *Upgrader) prune() {
	keep := map[string]bool{linkVersion(u.Paths.Current()): true, linkVersion(u.Paths.Previous()): true}
	entries, err := os.ReadDir(u.Paths.Versions())
	if err != nil {
		return
	}
	for _, e := range entries {
		if !keep[e.Name()] {
			_ = os.RemoveAll(u.Paths.Version(e.Name()))
		}
	}
}

func trim(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 400 {
		s = s[len(s)-400:]
	}
	return s
}
