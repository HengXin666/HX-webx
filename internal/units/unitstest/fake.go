// Package unitstest is an in-memory systemd for supervisor tests
package unitstest

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/units"
)

// Fake keeps units in memory; transient units vanish when stopped, as systemd collects them
type Fake struct {
	mu       sync.Mutex
	units    map[string]*fakeUnit
	nextPID  int
	calls    []string
	Now      func() time.Time
	FailNext map[string]error
	// Jobs answers Run; nil runs every job successfully with no output
	Jobs func(units.Job) units.JobResult
}

type fakeUnit struct {
	st        units.Status
	transient *units.Transient
}

var _ units.Driver = (*Fake)(nil)

func New() *Fake {
	return &Fake{units: map[string]*fakeUnit{}, nextPID: 1000, Now: time.Now, FailNext: map[string]error{}}
}

// Calls lists mutating calls as "verb unit", in order
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// ResetCalls forgets the recorded calls
func (f *Fake) ResetCalls() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = nil
}

// Installed adds an installed (non-transient) unit that is not running
func (f *Fake) Installed(unit string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.units[unit] = &fakeUnit{st: units.Status{Unit: unit, Loaded: true, Active: units.Inactive, Sub: "dead"}}
}

// Crash ends the main process with a failure; restart says whether systemd restarts it
func (f *Fake) Crash(unit string, restart bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	u := f.units[unit]
	if u == nil {
		return
	}
	u.st.ExecMainStatus = 1
	u.st.Result = "exit-code"
	if restart {
		u.st.NRestarts++
		f.run(u)
		return
	}
	u.st.Active, u.st.Sub, u.st.MainPID = units.Failed, "failed", 0
}

// CrashPending ends the main process with a failure and leaves the unit waiting out RestartSec, as real systemd shows it
// between a crash and the restart: activating, auto-restart, no main PID, NRestarts not yet counted
func (f *Fake) CrashPending(unit string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if u := f.units[unit]; u != nil {
		u.st.ExecMainStatus, u.st.Result = 1, "exit-code"
		u.st.Active, u.st.Sub, u.st.MainPID = units.Activating, "auto-restart", 0
	}
}

// Transient returns the spec a transient unit was created from
func (f *Fake) Transient(unit string) *units.Transient {
	f.mu.Lock()
	defer f.mu.Unlock()
	if u := f.units[unit]; u != nil {
		return u.transient
	}
	return nil
}

func (f *Fake) run(u *fakeUnit) {
	f.nextPID++
	u.st.Active, u.st.Sub, u.st.MainPID, u.st.Since = units.Active, "running", f.nextPID, f.Now()
}

func (f *Fake) record(verb, unit string) error {
	f.calls = append(f.calls, verb+" "+unit)
	if err := f.FailNext[verb+" "+unit]; err != nil {
		delete(f.FailNext, verb+" "+unit)
		return err
	}
	return nil
}

func (f *Fake) Version(context.Context) (int, error) { return 257, nil }

func (f *Fake) Show(_ context.Context, names ...string) ([]units.Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]units.Status, len(names))
	for i, n := range names {
		if u := f.units[n]; u != nil {
			out[i] = u.st
		} else {
			out[i] = units.Status{Unit: n, Active: units.Inactive, Sub: "dead"}
		}
	}
	return out, nil
}

func (f *Fake) StartTransient(_ context.Context, t units.Transient) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("run", t.Unit); err != nil {
		return err
	}
	if _, ok := f.units[t.Unit]; ok {
		return fmt.Errorf("unit %s already exists", t.Unit)
	}
	tc := t
	u := &fakeUnit{st: units.Status{Unit: t.Unit, Loaded: true, Slice: t.Slice, SpecHash: t.Hash()}, transient: &tc}
	f.run(u)
	f.units[t.Unit] = u
	return nil
}

func (f *Fake) Start(_ context.Context, unit string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("start", unit); err != nil {
		return err
	}
	u := f.units[unit]
	if u == nil {
		return fmt.Errorf("unit %s not found", unit)
	}
	if u.st.Active != units.Active {
		u.st.NRestarts = 0
		f.run(u)
	}
	return nil
}

func (f *Fake) Stop(_ context.Context, unit string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("stop", unit); err != nil {
		return err
	}
	u := f.units[unit]
	if u == nil {
		return nil
	}
	if u.transient != nil {
		delete(f.units, unit)
		return nil
	}
	u.st.Active, u.st.Sub, u.st.MainPID = units.Inactive, "dead", 0
	return nil
}

func (f *Fake) Restart(_ context.Context, unit string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("restart", unit); err != nil {
		return err
	}
	if u := f.units[unit]; u != nil {
		f.run(u)
		return nil
	}
	return fmt.Errorf("unit %s not found", unit)
}

func (f *Fake) Kill(_ context.Context, unit, _ string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.record("kill", unit); err != nil {
		return err
	}
	if u := f.units[unit]; u != nil {
		u.st.Active, u.st.Sub, u.st.MainPID, u.st.Result = units.Failed, "failed", 0, "signal"
	}
	return nil
}

func (f *Fake) ResetFailed(_ context.Context, unit string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if u := f.units[unit]; u != nil && u.st.Active == units.Failed {
		f.calls = append(f.calls, "reset-failed "+unit)
		if u.transient != nil {
			delete(f.units, unit)
		} else {
			u.st.Active, u.st.Sub = units.Inactive, "dead"
		}
	}
	return nil
}

func (f *Fake) Journal(_ context.Context, unit string, lines int) ([]string, error) {
	return []string{unit + " log line"}, nil
}

func (f *Fake) Run(_ context.Context, j units.Job) (units.JobResult, error) {
	f.mu.Lock()
	if err := f.record("job", j.Unit); err != nil {
		f.mu.Unlock()
		return units.JobResult{}, err
	}
	jobs := f.Jobs
	f.mu.Unlock()
	if jobs == nil {
		return units.JobResult{}, nil
	}
	return jobs(j), nil
}
