package lifecycle

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Systemctl runs `systemctl --user <args>`; tests replace it
type Systemctl interface {
	Run(ctx context.Context, args ...string) (string, error)
}

// UserSystemctl is the real one
type UserSystemctl struct{}

func (UserSystemctl) Run(ctx context.Context, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "systemctl", append([]string{"--user"}, args...)...)
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("systemctl --user %s: %s", strings.Join(args, " "), strings.TrimSpace(errb.String()+" "+err.Error()))
	}
	return out.String(), nil
}

// UnitState is what the upgrader reads about the daemon's unit
type UnitState struct {
	Active       string
	Sub          string
	MainPID      int
	NRestarts    int
	InvocationID string
	// StatusText is the daemon's STATUS=, which names its version once it is ready
	StatusText string
}

var showProps = "ActiveState,SubState,MainPID,NRestarts,InvocationID,StatusText"

func show(ctx context.Context, ctl Systemctl, unit string) (UnitState, error) {
	out, err := ctl.Run(ctx, "show", "--property="+showProps, "--", unit)
	if err != nil {
		return UnitState{}, err
	}
	var s UnitState
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch k {
		case "ActiveState":
			s.Active = v
		case "SubState":
			s.Sub = v
		case "MainPID":
			s.MainPID, _ = strconv.Atoi(v)
		case "NRestarts":
			s.NRestarts, _ = strconv.Atoi(v)
		case "InvocationID":
			s.InvocationID = v
		case "StatusText":
			s.StatusText = v
		}
	}
	return s, nil
}

// ReadyStatus is the STATUS= a ready daemon of version v reports; the upgrader waits for exactly this
func ReadyStatus(v string, safe bool) string {
	if safe {
		return "hx-webxd " + v + " safe mode"
	}
	return "hx-webxd " + v + " ready"
}
