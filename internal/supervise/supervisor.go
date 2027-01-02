package supervise

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/units"
)

// Kind separates services from apps: their own supervisor, slice, records and event types
type Kind string

const (
	KindService Kind = "service"
	KindApp     Kind = "app"
)

// Entry is one declared thing the supervisor can run
type Entry struct {
	Key string
	// Unit is the unit the daemon creates, or the installed unit it drives
	Unit string
	// Legacy are older unit names for the same thing, adopted by name when Unit is not there
	Legacy []string
	// Transient is how to create Unit; nil means Unit is installed and only started and stopped
	Transient *units.Transient
	Pinned    bool
	// Ready answers once the thing serves; nil means ready as soon as the unit is active
	Ready        func(context.Context) bool
	ReadyTimeout time.Duration
}

// Record is what survives a daemon restart for one entry
type Record struct {
	Kind    Kind
	Key     string
	Intent  Intent
	Unit    string
	Breaker Breaker
}

// Store keeps records and events; the SQLite store implements it
type Store interface {
	UnitRecords(ctx context.Context, kind string) ([]Record, error)
	PutUnitRecord(ctx context.Context, r Record) error
	AppendEvent(ctx context.Context, e event.Event) error
}

// ErrUnknown means no entry has that key
var ErrUnknown = errors.New("not declared")

// Supervisor owns the units of one kind. Each entry has its own lock, so a slow or crash-looping unit never holds up another
type Supervisor struct {
	kind   Kind
	drv    units.Driver
	store  Store
	policy Policy
	now    func() time.Time
	log    *slog.Logger

	mu      sync.Mutex
	entries map[string]*tracked
	order   []string
}

type tracked struct {
	mu sync.Mutex
	Entry
	rec Record
	// exits is the last Status.Exits seen; crashes are the growth between observations
	exits    int
	baseline bool
	upSince  time.Time
	lastPID  int
	last     units.Status
}

// Options tune a Supervisor; zero values take the defaults
type Options struct {
	Policy Policy
	Now    func() time.Time
	Log    *slog.Logger
}

func New(kind Kind, drv units.Driver, store Store, o Options) *Supervisor {
	if o.Policy.Threshold == 0 {
		o.Policy = DefaultPolicy
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	return &Supervisor{kind: kind, drv: drv, store: store, policy: o.Policy, now: o.Now, log: o.Log, entries: map[string]*tracked{}}
}

// Load sets the declared entries, keeping what is known about entries that stay
func (s *Supervisor) Load(ctx context.Context, entries []Entry) error {
	recs, err := s.store.UnitRecords(ctx, string(s.kind))
	if err != nil {
		return fmt.Errorf("read %s records: %w", s.kind, err)
	}
	byKey := map[string]Record{}
	for _, r := range recs {
		byKey[r.Key] = r
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	next := map[string]*tracked{}
	s.order = s.order[:0]
	for _, e := range entries {
		t := s.entries[e.Key]
		if t == nil {
			rec, ok := byKey[e.Key]
			if !ok {
				rec = Record{Kind: s.kind, Key: e.Key}
			}
			if rec.Unit == "" {
				rec.Unit = e.Unit
			}
			if rec.Breaker.Phase == "" {
				rec.Breaker.Phase = Closed
			}
			t = &tracked{rec: rec}
		}
		t.Entry = e
		next[e.Key] = t
		s.order = append(s.order, e.Key)
	}
	s.entries = next
	return nil
}

func (s *Supervisor) get(key string) (*tracked, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.entries[key]
	if t == nil {
		return nil, fmt.Errorf("%s %s: %w", s.kind, key, ErrUnknown)
	}
	return t, nil
}

func (s *Supervisor) all() []*tracked {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*tracked, 0, len(s.order))
	for _, k := range s.order {
		out = append(out, s.entries[k])
	}
	return out
}

// Adopt takes over the units already there after a daemon start. It only reads systemd: nothing is started, stopped or restarted
func (s *Supervisor) Adopt(ctx context.Context) error {
	all := s.all()
	var names []string
	for _, t := range all {
		names = append(names, t.Unit)
		names = append(names, t.Legacy...)
	}
	sts, err := s.drv.Show(ctx, names...)
	if err != nil {
		return err
	}
	byUnit := map[string]units.Status{}
	for _, st := range sts {
		byUnit[st.Unit] = st
	}
	for _, t := range all {
		t.mu.Lock()
		owner := byUnit[t.Unit]
		if !owner.Running() {
			for _, l := range t.Legacy {
				if byUnit[l].Running() {
					owner = byUnit[l]
					break
				}
			}
		}
		if owner.Unit == "" {
			owner.Unit = t.Unit
		}
		changed := t.rec.Unit != owner.Unit
		t.rec.Unit = owner.Unit
		t.observe(owner, s.now())
		t.exits, t.baseline = owner.Exits(), true
		if owner.Running() {
			if t.rec.Intent == IntentNone {
				t.rec.Intent, changed = IntentRun, true
			}
			s.emit(ctx, t, notify.Info, "adopted", fmt.Sprintf("%s 已接管 (%s, PID %d)", t.Key, owner.Unit, owner.MainPID),
				map[string]any{"unit": owner.Unit, "pid": owner.MainPID, "nRestarts": owner.NRestarts})
		}
		if changed {
			s.put(ctx, t)
		}
		t.mu.Unlock()
	}
	return nil
}

func (t *tracked) observe(st units.Status, now time.Time) {
	t.last = st
	switch {
	case st.Active != units.Active:
		t.upSince, t.lastPID = time.Time{}, 0
	case st.MainPID != t.lastPID || t.upSince.IsZero():
		t.lastPID = st.MainPID
		t.upSince = st.Since
		if t.upSince.IsZero() {
			t.upSince = now
		}
	}
}

func (s *Supervisor) put(ctx context.Context, t *tracked) {
	if err := s.store.PutUnitRecord(ctx, t.rec); err != nil {
		s.log.Warn("save unit record", "kind", s.kind, "key", t.Key, "err", err)
	}
}

func (s *Supervisor) emit(ctx context.Context, t *tracked, level notify.Level, action, msg string, detail map[string]any) {
	e := event.Event{At: s.now(), Level: level, Type: string(s.kind) + "." + action, Message: msg}
	if s.kind == KindService {
		e.Service = t.Key
	} else {
		detail["app"] = t.Key
	}
	e.Detail, _ = json.Marshal(detail)
	if err := s.store.AppendEvent(ctx, e); err != nil {
		s.log.Warn("append event", "type", e.Type, "err", err)
	}
	s.log.Info(msg, "type", e.Type)
}
