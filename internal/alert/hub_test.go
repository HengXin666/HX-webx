package alert

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
)

type recorder struct {
	mu  sync.Mutex
	evs []event.Event
}

func (r *recorder) record(_ context.Context, e event.Event) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.evs = append(r.evs, e)
}

func (r *recorder) types() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []string
	for _, e := range r.evs {
		out = append(out, e.Type)
	}
	return out
}

type hook struct {
	mu     sync.Mutex
	bodies []string
}

func newHook(t *testing.T) (*httptest.Server, *hook) {
	h := &hook{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		h.bodies = append(h.bodies, string(b))
		h.mu.Unlock()
	}))
	t.Cleanup(srv.Close)
	return srv, h
}

func config(url string, rules []notify.Rule, q notify.QuietHours) notify.Config {
	return notify.Config{
		Channels: []notify.Channel{notify.Desktop{Name: "d", Enabled: false},
			notify.Webhook{ID: "hook", Name: "hook", Enabled: true, URL: url, Method: "POST", Headers: map[string]string{}}},
		Rules: rules, Quiet: q,
	}
}

func TestRouteByKindAndLevel(t *testing.T) {
	c := config("http://x/", []notify.Rule{
		{Kinds: []string{"service.*"}, MinLevel: notify.Warn, Channels: []string{"hook"}},
		{Kinds: []string{"deploy.failed"}, MinLevel: notify.Info, Channels: []string{"hook", "desktop"}},
	}, notify.QuietHours{})
	for _, tc := range []struct {
		kind  string
		level notify.Level
		want  string
	}{
		{"service.crashed", notify.Warn, "hook"},
		{"service.crashed", notify.Info, ""},
		{"app.crashed", notify.Error, ""},
		{"deploy.failed", notify.Error, "hook"},
	} {
		if got := strings.Join(Route(c, Alert{Kind: tc.kind, Level: tc.level}), ","); got != tc.want {
			t.Errorf("%s/%s routes to %q, want %q (desktop is disabled)", tc.kind, tc.level, got, tc.want)
		}
	}
}

func TestQuietHoursWrapMidnightInTheirZone(t *testing.T) {
	q := notify.QuietHours{Enabled: true, Start: "23:00", End: "07:00", Timezone: "Asia/Shanghai"}
	at := func(hhmm string) time.Time {
		tm, _ := time.ParseInLocation("2006-01-02 15:04", "2027-01-02 "+hhmm, time.FixedZone("CST", 8*3600))
		return tm.UTC()
	}
	for hhmm, want := range map[string]bool{"23:30": true, "03:00": true, "06:59": true, "07:00": false, "12:00": false, "22:59": false} {
		if got := InQuiet(q, at(hhmm)); got != want {
			t.Errorf("%s quiet = %v, want %v", hhmm, got, want)
		}
	}
	q.Enabled = false
	if InQuiet(q, at("03:00")) {
		t.Error("disabled quiet hours still quiet")
	}
}

func TestQuietHoursHoldBackAllButAllowedErrors(t *testing.T) {
	srv, got := newHook(t)
	now := time.Date(2027, 1, 2, 17, 0, 0, 0, time.UTC) // 01:00 in Shanghai
	rec := &recorder{}
	q := notify.QuietHours{Enabled: true, Start: "23:00", End: "07:00", Timezone: "Asia/Shanghai", AllowErrors: true}
	h := NewHub(config(srv.URL, []notify.Rule{{Kinds: []string{"*"}, MinLevel: notify.Info, Channels: []string{"hook"}}}, q),
		Options{Record: rec.record, Now: func() time.Time { return now }})
	h.Dispatch(context.Background(), Alert{Kind: "service.crashed", Level: notify.Warn, Title: "t", Body: "b", Tag: "a"})
	h.Dispatch(context.Background(), Alert{Kind: "service.auto_disabled", Level: notify.Error, Title: "t", Body: "b", Tag: "b"})
	if len(got.bodies) != 1 || strings.Join(rec.types(), ",") != "notify.skipped,notify.sent" {
		t.Fatalf("bodies %v, events %v", got.bodies, rec.types())
	}
}

func TestRateLimitSummaryAndDedupe(t *testing.T) {
	srv, got := newHook(t)
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	rec := &recorder{}
	h := NewHub(config(srv.URL, []notify.Rule{{Kinds: []string{"*"}, MinLevel: notify.Info, Channels: []string{"hook"}}}, notify.QuietHours{}),
		Options{Record: rec.record, Now: func() time.Time { return now }})
	ctx := context.Background()
	h.Dispatch(ctx, Alert{Kind: "k", Level: notify.Warn, Title: "t", Body: "first", Tag: "same"})
	if r := h.Dispatch(ctx, Alert{Kind: "k", Level: notify.Warn, Title: "t", Body: "again", Tag: "same"}); !r[0].Deduped {
		t.Fatalf("repeat not deduped: %+v", r)
	}
	for i := 0; i < PerMinute+2; i++ {
		h.Dispatch(ctx, Alert{Kind: "k", Level: notify.Warn, Title: "t", Body: "n", Tag: string(rune('a' + i))})
	}
	if len(got.bodies) != PerMinute {
		t.Fatalf("delivered %d, want %d", len(got.bodies), PerMinute)
	}
	now = now.Add(61 * time.Second)
	h.Dispatch(ctx, Alert{Kind: "k", Level: notify.Warn, Title: "t", Body: "later", Tag: "z"})
	var last map[string]string
	_ = json.Unmarshal([]byte(got.bodies[len(got.bodies)-1]), &last)
	if !strings.Contains(last["body"], "另有 3 条通知因限流未送达") {
		t.Fatalf("summary = %q", last["body"])
	}
	// Test sends ignore the limit
	if r, ok := h.Test(ctx, "hook"); !ok || !r.OK {
		t.Fatalf("test = %+v %v", r, ok)
	}
}

func TestBodyTemplateEscapesAndURLMasks(t *testing.T) {
	v := map[string]string{"title": `a "q"` + "\n", "body": "b"}
	if got := renderBody(`{"t":"{{title}}","x":"{{nope}}"}`, v); got != `{"t":"a \"q\"\n","x":"{{nope}}"}` {
		t.Fatalf("body = %s", got)
	}
	if got := renderURL("https://h/{{title}}", map[string]string{"title": "a b&c"}); got != "https://h/a%20b%26c" {
		t.Fatalf("url = %s", got)
	}
	if MaskURL("https://api.telegram.org/bot123:abc/sendMessage") != "https://api.telegram.org/***" || MaskURL("https://ntfy.sh/") != "https://ntfy.sh/" {
		t.Fatal("mask")
	}
}
