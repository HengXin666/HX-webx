package supervise

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/units"
)

// Tick reads every unit once and accounts for what changed since the last read. An entry busy with an owner action is skipped this round
func (s *Supervisor) Tick(ctx context.Context) error {
	all := s.all()
	if len(all) == 0 {
		return nil
	}
	names := make([]string, len(all))
	for i, t := range all {
		t.mu.Lock()
		names[i] = t.rec.Unit
		t.mu.Unlock()
	}
	sts, err := s.drv.Show(ctx, names...)
	if err != nil {
		return err
	}
	for i, t := range all {
		if !t.mu.TryLock() {
			continue
		}
		if t.rec.Unit == sts[i].Unit {
			s.account(ctx, t, sts[i])
		}
		t.mu.Unlock()
	}
	return nil
}

func (s *Supervisor) account(ctx context.Context, t *tracked, st units.Status) {
	now := s.now()
	t.observe(st, now)
	exits := st.Exits()
	crashes := exits - t.exits
	if !t.baseline || crashes < 0 {
		crashes = 0
	}
	t.exits, t.baseline = exits, true
	dirty := false
	if crashes > 0 && t.rec.Intent != IntentStopped {
		// One circuit_open already speaks for a pinned unit that keeps crashing under systemd's backoff
		quiet := t.rec.Breaker.Phase == Cooling
		if !quiet {
			s.emit(ctx, t, notify.Warn, "crashed", fmt.Sprintf("%s 异常退出 (%s, 状态 %d), systemd 已重启 %d 次", t.Key, st.Result, st.ExecMainStatus, st.NRestarts),
				map[string]any{"unit": st.Unit, "result": st.Result, "status": st.ExecMainStatus, "nRestarts": st.NRestarts, "crashes": crashes})
		}
		var v Verdict
		t.rec.Breaker, v = s.policy.Crash(t.rec.Breaker, now, crashes, t.Pinned)
		dirty = true
		switch v {
		case Trip:
			s.trip(ctx, t, false)
		case Disable:
			s.trip(ctx, t, true)
		}
	}
	if t.Pinned && t.rec.Intent == IntentRun && t.rec.Breaker.Phase == Closed && st.Active == units.Failed {
		t.rec.Breaker, dirty = s.policy.SystemdGaveUp(t.rec.Breaker, now), true
		s.trip(ctx, t, false)
	}
	if b, over := s.policy.CoolingOver(t.rec.Breaker, now); over {
		t.rec.Breaker, dirty = b, true
		s.emit(ctx, t, notify.Info, "circuit_closed", fmt.Sprintf("%s 冷却结束", t.Key), map[string]any{"unit": t.rec.Unit, "trips": b.Trips})
		if t.rec.Intent == IntentRun && !t.last.Running() {
			if err := s.launch(ctx, t); err != nil {
				s.emit(ctx, t, notify.Error, "start_failed", fmt.Sprintf("%s 冷却后启动失败: %v", t.Key, err), map[string]any{"unit": t.rec.Unit})
			}
		}
	}
	if b, ok := s.policy.Recovered(t.rec.Breaker, now, t.upSince); ok {
		t.rec.Breaker, dirty = b, true
		s.emit(ctx, t, notify.Info, "recovered", fmt.Sprintf("%s 已稳定运行, 熔断计数清零", t.Key), map[string]any{"unit": t.rec.Unit})
	}
	if dirty {
		s.put(ctx, t)
	}
}

// trip acts on an opened circuit. An unpinned unit is stopped so systemd stops restarting it; a pinned one keeps systemd's own backoff
func (s *Supervisor) trip(ctx context.Context, t *tracked, disable bool) {
	b := t.rec.Breaker
	detail := map[string]any{"unit": t.rec.Unit, "trips": b.Trips, "pinned": t.Pinned}
	if !t.Pinned {
		if err := s.halt(ctx, t); err != nil {
			detail["stopError"] = err.Error()
		}
	}
	switch {
	case disable:
		s.emit(ctx, t, notify.Error, "auto_disabled", fmt.Sprintf("%s 连续 %d 次熔断, 已停用, 不再自动重启; 修好后手动启动", t.Key, b.Trips), detail)
	case t.Pinned:
		detail["backoffSec"] = int(b.Until.Sub(s.now()).Seconds())
		s.emit(ctx, t, notify.Warn, "circuit_open", fmt.Sprintf("%s 是常驻项, %s 内连崩 %d 次, 由 systemd 退避重试, 不会停用", t.Key, s.policy.Window, s.policy.Threshold), detail)
	default:
		detail["cooldownSec"] = int(b.Until.Sub(s.now()).Seconds())
		s.emit(ctx, t, notify.Warn, "circuit_open", fmt.Sprintf("%s %s 内连崩 %d 次, 熔断 %s 后再试", t.Key, s.policy.Window, s.policy.Threshold, b.Until.Sub(s.now()).Round(time.Second)), detail)
	}
}

// halt stops the unit and forgets its failed state; the exits baseline restarts from the stopped unit
func (s *Supervisor) halt(ctx context.Context, t *tracked) error {
	err := s.drv.Stop(ctx, t.rec.Unit)
	if rerr := s.drv.ResetFailed(ctx, t.rec.Unit); err == nil {
		err = rerr
	}
	t.baseline = false
	return err
}

// launch brings the entry's unit up: a transient unit is created fresh from the declaration, an installed one is started
func (s *Supervisor) launch(ctx context.Context, t *tracked) error {
	if t.rec.Unit != t.Unit {
		// Adopted under a legacy name: leave it, the new unit takes over from here
		if err := s.drv.Stop(ctx, t.rec.Unit); err != nil {
			return err
		}
		_ = s.drv.ResetFailed(ctx, t.rec.Unit)
		t.rec.Unit = t.Unit
	}
	t.baseline = false
	if t.Transient == nil {
		_ = s.drv.ResetFailed(ctx, t.Unit)
		return s.drv.Start(ctx, t.Unit)
	}
	// A transient unit that exited under RemainAfterExit, or failed, still holds the name
	if err := s.drv.Stop(ctx, t.Unit); err != nil && !errors.Is(err, units.ErrUnavailable) {
		s.log.Debug("stop before create", "unit", t.Unit, "err", err)
	}
	_ = s.drv.ResetFailed(ctx, t.Unit)
	if err := s.drv.StartTransient(ctx, *t.Transient); err != nil {
		return err
	}
	// A fresh unit starts from zero restarts, so a crash before the next tick still counts
	t.exits, t.baseline = 0, true
	return nil
}

// Result is how a start ended
type Result struct {
	Unit    string `json:"unit"`
	MainPID int    `json:"mainPid"`
	Ready   bool   `json:"ready"`
	Already bool   `json:"already,omitempty"`
}

// Start runs the entry, waiting until it is ready or its ready timeout passes. It re-arms a disabled breaker. Starting a running unit does nothing
func (s *Supervisor) Start(ctx context.Context, key string) (Result, error) {
	t, err := s.get(key)
	if err != nil {
		return Result{}, err
	}
	t.mu.Lock()
	sts, err := s.drv.Show(ctx, t.rec.Unit)
	if err != nil {
		t.mu.Unlock()
		return Result{}, err
	}
	t.rec.Intent = IntentRun
	t.rec.Breaker = Breaker{Phase: Closed}
	already := sts[0].Active == units.Active
	if !already {
		err = s.launch(ctx, t)
	}
	s.put(ctx, t)
	unit := t.rec.Unit
	t.mu.Unlock()
	if err != nil {
		s.emit(ctx, t, notify.Error, "start_failed", fmt.Sprintf("%s 启动失败: %v", key, err), map[string]any{"unit": unit})
		return Result{Unit: unit}, err
	}
	// A fresh transient unit starts from zero exits; any other unit is measured from where it stands now
	base := -1
	if !already && t.Transient != nil {
		base = 0
	}
	r, err := s.waitReady(ctx, t, unit, base)
	r.Already = already
	if err != nil {
		s.emit(ctx, t, notify.Error, "start_failed", fmt.Sprintf("%s 启动失败: %v", key, err), map[string]any{"unit": unit})
	}
	if err == nil && !already {
		s.emit(ctx, t, notify.Info, "started", fmt.Sprintf("%s 已启动 (PID %d, 就绪 %t)", key, r.MainPID, r.Ready), map[string]any{"unit": unit, "pid": r.MainPID, "ready": r.Ready})
	}
	return r, err
}

const readyPoll = 200 * time.Millisecond

// waitReady polls until the unit is up and ready. base is the unit's exit count before the start, or -1 to take it from the first read.
// Under Restart= a crashing unit never shows failed, it sits in auto-restart, so an exit past base is what ends the wait with an error
func (s *Supervisor) waitReady(ctx context.Context, t *tracked, unit string, base int) (Result, error) {
	r := Result{Unit: unit}
	deadline := time.Now().Add(max(t.ReadyTimeout, time.Second))
	for {
		sts, err := s.drv.Show(ctx, unit)
		if err != nil {
			return r, err
		}
		st := sts[0]
		r.MainPID = st.MainPID
		if base < 0 {
			base = st.Exits()
		}
		if st.Active == units.Failed {
			return r, fmt.Errorf("%s failed right after start (%s, status %d)", unit, st.Result, st.ExecMainStatus)
		}
		if st.Exits() > base {
			return r, fmt.Errorf("%s crashed during start (%s, status %d); systemd restarts it until the breaker opens", unit, st.Result, st.ExecMainStatus)
		}
		if st.Active == units.Active && (t.Ready == nil || t.Ready(ctx)) {
			r.Ready = true
			return r, nil
		}
		if time.Now().After(deadline) {
			return r, nil
		}
		select {
		case <-ctx.Done():
			return r, ctx.Err()
		case <-time.After(readyPoll):
		}
	}
}

// Stop stops the entry for good: the daemon never starts a unit the owner stopped
func (s *Supervisor) Stop(ctx context.Context, key string) error {
	return s.end(ctx, key, false)
}

// Kill sends SIGKILL to the whole cgroup, then stops the unit so systemd does not restart what the owner killed
func (s *Supervisor) Kill(ctx context.Context, key string) error {
	return s.end(ctx, key, true)
}

func (s *Supervisor) end(ctx context.Context, key string, kill bool) error {
	t, err := s.get(key)
	if err != nil {
		return err
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.rec.Intent = IntentStopped
	t.rec.Breaker = Breaker{Phase: Closed}
	s.put(ctx, t)
	if kill {
		if err := s.drv.Kill(ctx, t.rec.Unit, "SIGKILL"); err != nil {
			s.log.Debug("kill", "unit", t.rec.Unit, "err", err)
		}
	}
	err = s.halt(ctx, t)
	verb := map[bool]string{false: "stopped", true: "killed"}[kill]
	s.emit(ctx, t, notify.Info, verb, fmt.Sprintf("%s 已被用户%s", key, map[bool]string{false: "停止", true: "杀死"}[kill]), map[string]any{"unit": t.rec.Unit})
	return err
}

// Restart recreates a transient unit from the current declaration, or restarts an installed one
func (s *Supervisor) Restart(ctx context.Context, key string) (Result, error) {
	return s.restart(ctx, key, false)
}

// Relaunch is Restart for a build that already ran: the new unit skips PreExec on this start
func (s *Supervisor) Relaunch(ctx context.Context, key string) (Result, error) {
	return s.restart(ctx, key, true)
}

func (s *Supervisor) restart(ctx context.Context, key string, skipPre bool) (Result, error) {
	t, err := s.get(key)
	if err != nil {
		return Result{}, err
	}
	t.mu.Lock()
	t.rec.Intent = IntentRun
	t.rec.Breaker = Breaker{Phase: Closed}
	if t.Transient == nil && t.rec.Unit == t.Unit {
		t.baseline = false
		_ = s.drv.ResetFailed(ctx, t.Unit)
		err = s.drv.Restart(ctx, t.Unit)
	} else if skipPre && t.Transient != nil {
		declared := t.Transient
		skipped := *declared
		skipped.SkipPreExec = true
		t.Transient = &skipped
		err = s.launch(ctx, t)
		t.Transient = declared
	} else {
		err = s.launch(ctx, t)
	}
	s.put(ctx, t)
	unit := t.rec.Unit
	t.mu.Unlock()
	if err != nil {
		return Result{Unit: unit}, err
	}
	s.emit(ctx, t, notify.Info, "restarted", fmt.Sprintf("%s 已由用户重启", key), map[string]any{"unit": unit})
	base := -1
	if t.Transient != nil {
		base = 0
	}
	return s.waitReady(ctx, t, unit, base)
}

// Status is one entry as the owner sees it
type Status struct {
	Kind      Kind      `json:"kind"`
	Key       string    `json:"key"`
	Unit      string    `json:"unit"`
	Active    string    `json:"active"`
	Sub       string    `json:"sub"`
	MainPID   int       `json:"mainPid"`
	NRestarts int       `json:"nRestarts"`
	ExitCode  int       `json:"exitStatus"`
	Memory    *uint64   `json:"memoryBytes,omitempty"`
	CPUNanos  *uint64   `json:"cpuNanos,omitempty"`
	Tasks     *uint64   `json:"tasks,omitempty"`
	Since     time.Time `json:"since,omitzero"`
	Slice     string    `json:"slice,omitempty"`
	Stale     bool      `json:"stale,omitempty"`
	Intent    Intent    `json:"intent,omitempty"`
	Pinned    bool      `json:"pinned,omitempty"`
	Breaker   Breaker   `json:"breaker"`
}

// Statuses reads every entry's unit fresh
func (s *Supervisor) Statuses(ctx context.Context) ([]Status, error) {
	all := s.all()
	names := make([]string, len(all))
	for i, t := range all {
		t.mu.Lock()
		names[i] = t.rec.Unit
		t.mu.Unlock()
	}
	sts, err := s.drv.Show(ctx, names...)
	if err != nil {
		return nil, err
	}
	out := make([]Status, len(all))
	for i, t := range all {
		st := sts[i]
		t.mu.Lock()
		out[i] = Status{
			Kind: s.kind, Key: t.Key, Unit: st.Unit, Active: string(st.Active), Sub: st.Sub, MainPID: st.MainPID,
			NRestarts: st.NRestarts, ExitCode: st.ExecMainStatus, Memory: st.MemoryBytes, CPUNanos: st.CPUNanos, Tasks: st.Tasks,
			Since: st.Since, Slice: st.Slice, Intent: t.rec.Intent, Pinned: t.Pinned, Breaker: t.rec.Breaker,
			Stale: t.Transient != nil && st.SpecHash != "" && st.SpecHash != t.Transient.Hash(),
		}
		t.mu.Unlock()
	}
	return out, nil
}
