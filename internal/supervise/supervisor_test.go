package supervise

import (
	"context"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/units"
	"github.com/HengXin666/HX-webx/internal/units/unitstest"
)

type memStore struct {
	mu     sync.Mutex
	recs   map[string]Record
	events []event.Event
}

func newMem() *memStore { return &memStore{recs: map[string]Record{}} }

func (m *memStore) UnitRecords(_ context.Context, kind string) ([]Record, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []Record
	for _, r := range m.recs {
		if string(r.Kind) == kind {
			out = append(out, r)
		}
	}
	return out, nil
}

func (m *memStore) PutUnitRecord(_ context.Context, r Record) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.recs[string(r.Kind)+"/"+r.Key] = r
	return nil
}

func (m *memStore) AppendEvent(_ context.Context, e event.Event) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.events = append(m.events, e)
	return nil
}

func (m *memStore) types() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []string
	for _, e := range m.events {
		out = append(out, e.Type)
	}
	return out
}

type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

type rig struct {
	t     *testing.T
	ctx   context.Context
	drv   *unitstest.Fake
	store *memStore
	clock *clock
}

func newRig(t *testing.T) *rig {
	c := &clock{t: time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)}
	drv := unitstest.New()
	drv.Now = c.now
	return &rig{t: t, ctx: context.Background(), drv: drv, store: newMem(), clock: c}
}

func entry(key string, pinned bool) Entry {
	unit := "hx-svc-" + key + ".service"
	return Entry{Key: key, Unit: unit, Pinned: pinned, Transient: &units.Transient{
		Unit: unit, Slice: units.SliceServices, Exec: []string{"/bin/true"},
		Backoff: backoff(units.RestartOnFailure, 2*time.Second, pinned),
	}}
}

// daemon is one run of the daemon: a fresh supervisor over the same systemd and store
func (r *rig) daemon(entries ...Entry) *Supervisor {
	s := New(KindService, r.drv, r.store, Options{Now: r.clock.now})
	if err := s.Load(r.ctx, entries); err != nil {
		r.t.Fatal(err)
	}
	if err := s.Adopt(r.ctx); err != nil {
		r.t.Fatal(err)
	}
	return s
}

func (r *rig) status(s *Supervisor, key string) Status {
	sts, err := s.Statuses(r.ctx)
	if err != nil {
		r.t.Fatal(err)
	}
	for _, st := range sts {
		if st.Key == key {
			return st
		}
	}
	r.t.Fatalf("no status for %s", key)
	return Status{}
}

func (r *rig) tick(s *Supervisor) {
	if err := s.Tick(r.ctx); err != nil {
		r.t.Fatal(err)
	}
}

// crashLoop has systemd restart the unit n times, the daemon reading it after each
func (r *rig) crashLoop(s *Supervisor, unit string, n int) {
	for range n {
		r.drv.Crash(unit, true)
		r.clock.advance(3 * time.Second)
		r.tick(s)
	}
}

func (r *rig) start(s *Supervisor, key string) Result {
	res, err := s.Start(r.ctx, key)
	if err != nil {
		r.t.Fatal(err)
	}
	return res
}

func TestDaemonRestartAdoptsRunningUnitsWithoutTouchingThem(t *testing.T) {
	r := newRig(t)
	first := r.daemon(entry("api", false), entry("web", false))
	api, web := r.start(first, "api"), r.start(first, "web")

	r.drv.ResetCalls()
	second := r.daemon(entry("api", false), entry("web", false))
	r.tick(second)

	if calls := r.drv.Calls(); len(calls) != 0 {
		t.Fatalf("adopting called systemd: %v", calls)
	}
	if got := r.status(second, "api"); got.MainPID != api.MainPID || got.Intent != IntentRun {
		t.Fatalf("api after restart = %+v, started as pid %d", got, api.MainPID)
	}
	if got := r.status(second, "web"); got.MainPID != web.MainPID {
		t.Fatalf("web pid %d, started as %d", got.MainPID, web.MainPID)
	}
	if n := strings.Count(strings.Join(r.store.types(), " "), "service.adopted"); n != 2 {
		t.Fatalf("adopted events = %d: %v", n, r.store.types())
	}
}

func TestAdoptTakesALegacyUnitByName(t *testing.T) {
	r := newRig(t)
	legacy := "hx-app-svc-api.service"
	_ = r.drv.StartTransient(r.ctx, units.Transient{Unit: legacy})
	r.drv.ResetCalls()
	e := entry("api", false)
	e.Legacy = []string{legacy}
	s := r.daemon(e)
	if got := r.status(s, "api"); got.Unit != legacy || got.Active != "active" || len(r.drv.Calls()) != 0 {
		t.Fatalf("status = %+v, calls %v", got, r.drv.Calls())
	}
	// The next owner restart moves it to the new unit
	if _, err := s.Restart(r.ctx, "api"); err != nil {
		t.Fatal(err)
	}
	if got := r.status(s, "api"); got.Unit != e.Unit || got.Active != "active" {
		t.Fatalf("after restart = %+v", got)
	}
}

func TestUnpinnedCrashLoopCoolsDownThenIsDisabled(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("api", false))
	r.start(s, "api")

	r.crashLoop(s, "hx-svc-api.service", 3)
	st := r.status(s, "api")
	if st.Breaker.Phase != Cooling || st.Active != "inactive" {
		t.Fatalf("after 3 crashes = %+v", st)
	}
	r.clock.advance(31 * time.Second)
	r.tick(s)
	if st := r.status(s, "api"); st.Breaker.Phase != Closed || st.Active != "active" {
		t.Fatalf("after cooldown = %+v", st)
	}

	r.crashLoop(s, "hx-svc-api.service", 3)
	if st := r.status(s, "api"); st.Breaker.Phase != Disabled || st.Active != "inactive" {
		t.Fatalf("second trip = %+v", st)
	}
	r.drv.ResetCalls()
	r.clock.advance(10 * time.Minute)
	r.tick(s)
	if calls := r.drv.Calls(); len(calls) != 0 {
		t.Fatalf("a disabled unit was touched: %v", calls)
	}
	want := []string{"service.circuit_open", "service.circuit_closed", "service.auto_disabled"}
	for _, w := range want {
		if !slices.Contains(r.store.types(), w) {
			t.Fatalf("missing %s in %v", w, r.store.types())
		}
	}

	// The owner's start re-arms it
	r.start(s, "api")
	if st := r.status(s, "api"); st.Breaker.Phase != Closed || st.Breaker.Trips != 0 || st.Active != "active" {
		t.Fatalf("after owner start = %+v", st)
	}
}

func TestPinnedIsNeverGivenUp(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("pxy", true))
	r.start(s, "pxy")
	r.drv.ResetCalls()
	wantPause := []time.Duration{30 * time.Second, time.Minute, 2 * time.Minute, 5 * time.Minute, 5 * time.Minute}
	for trip := 1; trip <= 5; trip++ {
		r.crashLoop(s, "hx-svc-pxy.service", 3)
		st := r.status(s, "pxy")
		if st.Breaker.Phase != Cooling || st.Breaker.Trips != trip || st.Active != "active" {
			t.Fatalf("trip %d = %+v", trip, st)
		}
		if pause := st.Breaker.Until.Sub(r.clock.now()); pause != wantPause[trip-1] {
			t.Fatalf("trip %d pause = %s", trip, pause)
		}
		// Still crashing under systemd's backoff, so it never counts as stable
		for r.status(s, "pxy").Breaker.Phase == Cooling {
			r.crashLoop(s, "hx-svc-pxy.service", 1)
			r.clock.advance(17 * time.Second)
		}
	}
	if slices.Contains(r.store.types(), "service.auto_disabled") || slices.Contains(r.drv.Calls(), "stop hx-svc-pxy.service") {
		t.Fatalf("pinned unit was stopped or disabled: %v %v", r.store.types(), r.drv.Calls())
	}
	// systemd gave up on it anyway (an installed unit's own limits): the daemon starts it after the backoff
	r.clock.advance(10 * time.Minute)
	r.tick(s)
	r.drv.Crash("hx-svc-pxy.service", false)
	r.tick(s)
	if st := r.status(s, "pxy"); st.Active != "failed" || st.Breaker.Phase != Cooling {
		t.Fatalf("after systemd gave up = %+v", st)
	}
	r.clock.advance(6 * time.Minute)
	r.tick(s)
	if st := r.status(s, "pxy"); st.Active != "active" {
		t.Fatalf("pinned failed unit not brought back: %+v", st)
	}
}

func TestStableRunClearsTrips(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("api", false))
	r.start(s, "api")
	r.crashLoop(s, "hx-svc-api.service", 3)
	r.clock.advance(31 * time.Second)
	r.tick(s)
	r.clock.advance(61 * time.Second)
	r.tick(s)
	if st := r.status(s, "api"); st.Breaker.Trips != 0 {
		t.Fatalf("trips after a stable minute = %d", st.Breaker.Trips)
	}
	// So the next loop cools down again instead of disabling
	r.crashLoop(s, "hx-svc-api.service", 3)
	if st := r.status(s, "api"); st.Breaker.Phase != Cooling {
		t.Fatalf("phase = %s", st.Breaker.Phase)
	}
}

func TestOwnerStoppedUnitIsNeverRevived(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("api", true))
	r.start(s, "api")
	if err := s.Stop(r.ctx, "api"); err != nil {
		t.Fatal(err)
	}
	r.drv.ResetCalls()
	for range 5 {
		r.clock.advance(10 * time.Minute)
		r.tick(s)
	}
	again := r.daemon(entry("api", true))
	r.tick(again)
	if calls := r.drv.Calls(); len(calls) != 0 {
		t.Fatalf("stopped unit touched: %v", calls)
	}
	if st := r.status(again, "api"); st.Intent != IntentStopped || st.Active != "inactive" {
		t.Fatalf("after daemon restart = %+v", st)
	}
}

func TestKillIsFinal(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("api", false))
	r.start(s, "api")
	if err := s.Kill(r.ctx, "api"); err != nil {
		t.Fatal(err)
	}
	r.tick(s)
	if st := r.status(s, "api"); st.Active != "inactive" || st.Intent != IntentStopped || slices.Contains(r.store.types(), "service.crashed") {
		t.Fatalf("after kill = %+v, events %v", st, r.store.types())
	}
}

func TestOneCrashLoopLeavesOthersAlone(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("bad", false), entry("good", false))
	r.start(s, "bad")
	good := r.start(s, "good")
	r.drv.ResetCalls()
	r.crashLoop(s, "hx-svc-bad.service", 6)
	for _, c := range r.drv.Calls() {
		if strings.Contains(c, "good") {
			t.Fatalf("good unit touched: %v", r.drv.Calls())
		}
	}
	if st := r.status(s, "good"); st.MainPID != good.MainPID || st.Active != "active" || st.Breaker.Trips != 0 {
		t.Fatalf("good = %+v", st)
	}
}

func TestGroupStartsInOrderAndStopsInReverse(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("db", false), entry("api", false), entry("web", false))
	res := s.StartGroup(r.ctx, []string{"db", "api", "web"})
	for _, m := range res {
		if !m.Ready || m.Error != "" {
			t.Fatalf("start results = %+v", res)
		}
	}
	var runs []string
	for _, c := range r.drv.Calls() {
		if strings.HasPrefix(c, "run ") {
			runs = append(runs, c)
		}
	}
	if !slices.Equal(runs, []string{"run hx-svc-db.service", "run hx-svc-api.service", "run hx-svc-web.service"}) {
		t.Fatalf("start order = %v", runs)
	}
	r.drv.ResetCalls()
	s.StopGroup(r.ctx, []string{"db", "api", "web"})
	var stops []string
	for _, c := range r.drv.Calls() {
		if strings.HasPrefix(c, "stop ") {
			stops = append(stops, c)
		}
	}
	if !slices.Equal(stops, []string{"stop hx-svc-web.service", "stop hx-svc-api.service", "stop hx-svc-db.service"}) {
		t.Fatalf("stop order = %v", stops)
	}
}

func TestGroupWaitsForEachMemberToBeReady(t *testing.T) {
	r := newRig(t)
	var order []string
	ready := func(key string, after int) Entry {
		e := entry(key, false)
		n := 0
		e.ReadyTimeout = 5 * time.Second
		e.Ready = func(context.Context) bool {
			n++
			order = append(order, key)
			return n > after
		}
		return e
	}
	s := r.daemon(ready("db", 2), ready("api", 0))
	s.StartGroup(r.ctx, []string{"db", "api"})
	if !slices.Equal(order, []string{"db", "db", "db", "api"}) {
		t.Fatalf("probe order = %v", order)
	}
}

// On real systemd a unit under Restart= that crashes never shows failed; it waits in auto-restart. Start must say it crashed
func TestStartReportsCrashWhileSystemdRestarts(t *testing.T) {
	r := newRig(t)
	e := entry("crashy", false)
	e.ReadyTimeout = 5 * time.Second
	probes := 0
	e.Ready = func(context.Context) bool {
		probes++
		r.drv.CrashPending(e.Unit)
		return false
	}
	s := r.daemon(e)
	if _, err := s.Start(r.ctx, "crashy"); err == nil || !strings.Contains(err.Error(), "crashed during start") {
		t.Fatalf("Start err = %v, want crashed during start", err)
	}
	if probes != 1 {
		t.Fatalf("probes = %d, want the wait to end at the first read after the crash", probes)
	}
	if types := r.store.types(); !slices.Contains(types, "service.start_failed") || slices.Contains(types, "service.started") {
		t.Fatalf("events = %v", types)
	}
}

func TestStartOfRunningUnitIgnoresEarlierRestarts(t *testing.T) {
	r := newRig(t)
	s := r.daemon(entry("api", false))
	r.start(s, "api")
	r.drv.Crash("hx-svc-api.service", true)
	if res := r.start(s, "api"); !res.Already || !res.Ready {
		t.Fatalf("second start = %+v", res)
	}
}
