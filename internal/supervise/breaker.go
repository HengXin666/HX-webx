// Package supervise owns managed units for one kind of thing; systemd restarts crashes, this package only accounts for them.
// See .agents/notes/implemented/architecture/2027-01-02-units-own-managed-processes.md
package supervise

import "time"

// Intent is what the owner last asked for; a unit the owner stopped is never started by the daemon
type Intent string

const (
	IntentNone    Intent = ""
	IntentRun     Intent = "run"
	IntentStopped Intent = "stopped"
)

// Phase is the circuit breaker's state
type Phase string

const (
	// Closed lets systemd restart crashes as usual
	Closed Phase = "closed"
	// Cooling holds an unpinned unit stopped, or lets a pinned one back off, until Until
	Cooling Phase = "cooling"
	// Disabled gave up on an unpinned unit; only the owner's next start re-arms it
	Disabled Phase = "disabled"
)

// Breaker counts crashes of one unit; Trips counts circuits opened in a row without a stable run between them
type Breaker struct {
	Phase   Phase       `json:"phase"`
	Crashes []time.Time `json:"crashes,omitempty"`
	Trips   int         `json:"trips,omitempty"`
	Until   time.Time   `json:"until,omitzero"`
}

// Policy is the breaker's numbers
type Policy struct {
	Window    time.Duration
	Threshold int
	Cooldown  time.Duration
	// DisableAfter trips in a row give an unpinned unit up
	DisableAfter int
	// PinnedBackoff is the pause after each trip of a pinned unit, the last step repeating
	PinnedBackoff []time.Duration
	// Stable running this long clears Trips
	Stable time.Duration
}

// DefaultPolicy keeps the Node watchdog's numbers: 3 crashes in 60s open the circuit
var DefaultPolicy = Policy{
	Window:        60 * time.Second,
	Threshold:     3,
	Cooldown:      30 * time.Second,
	DisableAfter:  2,
	PinnedBackoff: []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 5 * time.Minute},
	Stable:        60 * time.Second,
}

// Verdict is what a crash leads to
type Verdict int

const (
	Keep Verdict = iota
	Trip
	Disable
)

const crashesKept = 12

// Crash records n crashes seen at now
func (p Policy) Crash(b Breaker, now time.Time, n int, pinned bool) (Breaker, Verdict) {
	if b.Phase == "" {
		b.Phase = Closed
	}
	kept := b.Crashes[:0:0]
	for _, t := range b.Crashes {
		if now.Sub(t) < p.Window {
			kept = append(kept, t)
		}
	}
	for range n {
		kept = append(kept, now)
	}
	if len(kept) > crashesKept {
		kept = kept[len(kept)-crashesKept:]
	}
	b.Crashes = kept
	if b.Phase != Closed || len(kept) < p.Threshold {
		return b, Keep
	}
	b.Trips++
	b.Crashes = nil
	if !pinned && b.Trips >= p.DisableAfter {
		b.Phase, b.Until = Disabled, time.Time{}
		return b, Disable
	}
	pause := p.Cooldown
	if pinned {
		pause = p.PinnedBackoff[min(b.Trips, len(p.PinnedBackoff))-1]
	}
	b.Phase, b.Until = Cooling, now.Add(pause)
	return b, Trip
}

// SystemdGaveUp opens the circuit of a pinned unit systemd stopped restarting, so the daemon starts it after the backoff
func (p Policy) SystemdGaveUp(b Breaker, now time.Time) Breaker {
	b.Trips++
	b.Crashes = nil
	b.Phase, b.Until = Cooling, now.Add(p.PinnedBackoff[min(b.Trips, len(p.PinnedBackoff))-1])
	return b
}

// CoolingOver closes a circuit whose pause has passed
func (p Policy) CoolingOver(b Breaker, now time.Time) (Breaker, bool) {
	if b.Phase != Cooling || now.Before(b.Until) {
		return b, false
	}
	b.Phase, b.Until, b.Crashes = Closed, time.Time{}, nil
	return b, true
}

// Recovered clears Trips after a run that stayed up for Stable
func (p Policy) Recovered(b Breaker, now, upSince time.Time) (Breaker, bool) {
	if b.Phase != Closed || b.Trips == 0 || upSince.IsZero() || now.Sub(upSince) < p.Stable {
		return b, false
	}
	b.Trips, b.Crashes = 0, nil
	return b, true
}
