package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/alert"
	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units/unitstest"
)

// testRecords keeps supervisor records in the test's store and sends events through the bus
type testRecords struct {
	st  *store.Store
	bus *Bus
}

func (r testRecords) UnitRecords(ctx context.Context, kind string) ([]supervise.Record, error) {
	rows, err := r.st.UnitStates(ctx, kind)
	if err != nil {
		return nil, err
	}
	var out []supervise.Record
	for _, u := range rows {
		rec := supervise.Record{Kind: supervise.Kind(u.Kind), Key: u.Key, Intent: supervise.Intent(u.Intent), Unit: u.Unit}
		_ = json.Unmarshal(u.Breaker, &rec.Breaker)
		out = append(out, rec)
	}
	return out, nil
}

func (r testRecords) PutUnitRecord(ctx context.Context, rec supervise.Record) error {
	b, _ := json.Marshal(rec.Breaker)
	return r.st.PutUnitState(ctx, store.UnitState{Kind: string(rec.Kind), Key: rec.Key, Intent: string(rec.Intent), Unit: rec.Unit, Breaker: b})
}

func (r testRecords) AppendEvent(ctx context.Context, e event.Event) error {
	return r.bus.AppendEvent(ctx, e)
}

// fakeDesktop records notifications instead of showing them
type fakeDesktop struct {
	mu   sync.Mutex
	sent []string
}

func (d *fakeDesktop) Send(_ context.Context, title, body, _ string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.sent = append(d.sent, title+"|"+body)
	return nil
}

func (d *fakeDesktop) Available() (bool, string) { return true, "" }

func (d *fakeDesktop) count() int {
	d.mu.Lock()
	defer d.mu.Unlock()
	return len(d.sent)
}

type harness struct {
	t        *testing.T
	srv      *Server
	h        http.Handler
	st       *store.Store
	fake     *unitstest.Fake
	desktop  *fakeDesktop
	password string
}

// newHarness builds a server on a temp store with an in-memory systemd; the login is generated here, never committed
func newHarness(t *testing.T) *harness {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	pw, _ := randomHex(8)
	desktopTok, _ := randomHex(8)
	login, err := HashLogin("owner", pw)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Apply(ctx, store.Batch{Auth: &login}); err != nil {
		t.Fatal(err)
	}
	bus := NewBus(st)
	desk := &fakeDesktop{}
	hub := alert.NewHub(alert.DefaultConfig(time.Now().Add(-time.Second)), alert.Options{
		Save:    func(ctx context.Context, c notify.Config) error { return st.Apply(ctx, store.Batch{Notify: &c}) },
		Record:  bus.Record,
		Desktop: desk,
	})
	bus.Alerts = func(ctx context.Context, a alert.Alert) { hub.Dispatch(ctx, a) }
	fake := unitstest.New()
	rec := testRecords{st: st, bus: bus}
	s := New(Config{
		Store: st, Auth: NewAuth(login, "hxd_"+desktopTok, true), Hub: hub, Bus: bus,
		Services: supervise.New(supervise.KindService, fake, rec, supervise.Options{}),
		Apps:     supervise.New(supervise.KindApp, fake, rec, supervise.Options{}),
		Units:    fake, KillEnabled: true, DataDir: "/tmp/test",
	})
	if err := s.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	return &harness{t: t, srv: s, h: s.Handler(), st: st, fake: fake, desktop: desk, password: pw}
}

type reqOpt func(*http.Request)

// remote makes the request come from a non-local peer, so it must authenticate
func remote(r *http.Request) { r.RemoteAddr = "192.0.2.7:4242" }

// local marks the peer as a process of this user, as PeerContext would for a loopback or socket client
func local(r *http.Request) {
	*r = *r.WithContext(context.WithValue(r.Context(), peerKey{}, peer{local: true, uid: 1000}))
}

func withHeader(k, v string) reqOpt { return func(r *http.Request) { r.Header.Set(k, v) } }

// do sends a request from a local peer unless an option says otherwise
func (h *harness) do(method, path string, body any, opts ...reqOpt) *httptest.ResponseRecorder {
	h.t.Helper()
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		rd = strings.NewReader(b)
	default:
		raw, _ := json.Marshal(b)
		rd = bytes.NewReader(raw)
	}
	r := httptest.NewRequest(method, path, rd)
	if rd != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if len(opts) == 0 {
		opts = []reqOpt{local}
	}
	for _, o := range opts {
		o(r)
	}
	w := httptest.NewRecorder()
	h.h.ServeHTTP(w, r)
	return w
}

// envelope decodes {ok, data, error}
type envelope struct {
	OK        bool            `json:"ok"`
	Data      json.RawMessage `json:"data"`
	Error     string          `json:"error"`
	NeedLogin bool            `json:"needLogin"`
}

func (h *harness) call(method, path string, body any, wantStatus int, opts ...reqOpt) envelope {
	h.t.Helper()
	w := h.do(method, path, body, opts...)
	if w.Code != wantStatus {
		h.t.Fatalf("%s %s = %d, want %d: %s", method, path, w.Code, wantStatus, w.Body.String())
	}
	var e envelope
	if err := json.Unmarshal(w.Body.Bytes(), &e); err != nil {
		h.t.Fatalf("%s %s: not JSON: %s", method, path, w.Body.String())
	}
	if e.OK != (wantStatus < 300) {
		h.t.Fatalf("%s %s: ok=%v for status %d: %s", method, path, e.OK, wantStatus, w.Body.String())
	}
	return e
}

func decode[T any](t *testing.T, raw json.RawMessage) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return v
}

// waitFor polls cond for up to two seconds
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func eventOf(typ, msg string) event.Event {
	return event.Event{At: time.Now(), Level: notify.Warn, Type: typ, Service: "svc", Message: msg}
}

func jsonText(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
