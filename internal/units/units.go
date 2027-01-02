// Package units is the only code that talks to systemd --user; see .agents/notes/implemented/architecture/2027-01-02-units-own-managed-processes.md
package units

import (
	"context"
	"errors"
	"time"
)

// Slices: hx-webx-svc.slice and hx-webx-app.slice sit under hx-webx.slice by systemd's dash naming, beside the daemon's own unit
const (
	SliceDaemon   = "hx-webx.slice"
	SliceServices = "hx-webx-svc.slice"
	SliceApps     = "hx-webx-app.slice"
)

// ActiveState is systemd's ActiveState
type ActiveState string

const (
	Active       ActiveState = "active"
	Reloading    ActiveState = "reloading"
	Inactive     ActiveState = "inactive"
	Failed       ActiveState = "failed"
	Activating   ActiveState = "activating"
	Deactivating ActiveState = "deactivating"
)

// Status is one unit as `systemctl show` reports it; counters systemd leaves unset are nil
type Status struct {
	Unit           string
	Loaded         bool
	Active         ActiveState
	Sub            string
	Result         string
	MainPID        int
	NRestarts      int
	ExecMainStatus int
	MemoryBytes    *uint64
	CPUNanos       *uint64
	Tasks          *uint64
	Since          time.Time
	Slice          string
	SpecHash       string
	NeedReload     bool
}

// Running is true while the unit holds processes or is about to again
func (s Status) Running() bool {
	return s.Active == Active || s.Active == Activating || s.Active == Reloading || s.Active == Deactivating
}

// Exits counts the unit's failed exits: each auto restart, plus the exit systemd has not restarted yet
func (s Status) Exits() int {
	n := s.NRestarts
	if s.Active == Failed || (len(s.Sub) >= 12 && s.Sub[:12] == "auto-restart") {
		n++
	}
	return n
}

// ErrUnavailable means there is no reachable systemd --user manager
var ErrUnavailable = errors.New("systemd --user is not reachable")

// Driver is every systemd operation the supervisors use
type Driver interface {
	// Version is the manager's major version, used to pick properties older managers reject
	Version(ctx context.Context) (int, error)
	// Show returns one Status per name, in order; a unit systemd does not know comes back not loaded and inactive
	Show(ctx context.Context, units ...string) ([]Status, error)
	StartTransient(ctx context.Context, t Transient) error
	Start(ctx context.Context, unit string) error
	// Stop also cancels a queued automatic restart
	Stop(ctx context.Context, unit string) error
	Restart(ctx context.Context, unit string) error
	// Kill signals every process in the unit's cgroup
	Kill(ctx context.Context, unit, signal string) error
	ResetFailed(ctx context.Context, unit string) error
	Journal(ctx context.Context, unit string, lines int) ([]string, error)
	// Run runs a job to its end; a non-zero exit is a result, not an error
	Run(ctx context.Context, j Job) (JobResult, error)
}
