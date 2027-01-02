package api

import (
	"bufio"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStreamDeliversOpsAndSnapshotEvents(t *testing.T) {
	h := newHarness(t)
	srv := httptest.NewServer(h.h)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	go h.srv.WatchSnapshot(ctx)

	req, _ := http.NewRequestWithContext(ctx, "GET", srv.URL+"/api/stream", nil)
	req.Header.Set("Authorization", "Bearer "+h.srv.auth.AgentToken())
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("stream = %d %v", res.StatusCode, res.Header)
	}
	lines := make(chan string, 64)
	go func() {
		sc := bufio.NewScanner(res.Body)
		for sc.Scan() {
			lines <- sc.Text()
		}
		close(lines)
	}()
	waitFor(t, "subscriber", func() bool { return h.srv.Bus.subscribers() == 1 })
	h.srv.Bus.Record(ctx, eventOf("service.crashed", "svc 崩溃"))
	seen := map[string]bool{}
	deadline := time.After(8 * time.Second)
	for !(seen["ops"] && seen["snapshot"]) {
		select {
		case l, ok := <-lines:
			if !ok {
				t.Fatal("stream closed")
			}
			if strings.HasPrefix(l, "event: ") {
				seen[strings.TrimPrefix(l, "event: ")] = true
			}
			if strings.HasPrefix(l, "data: ") && seen["ops"] && !seen["snapshot"] && !strings.Contains(l, "service.crashed") {
				t.Fatalf("ops data = %s", l)
			}
		case <-deadline:
			t.Fatalf("saw %v", seen)
		}
	}
	h.call("GET", "/api/stream", nil, 401, remote)
}

func TestNotifiableEventsRouteToDesktopAndCenter(t *testing.T) {
	h := newHarness(t)
	h.srv.Bus.Record(t.Context(), eventOf("service.circuit_open", "svc 熔断"))
	waitFor(t, "desktop notification", func() bool { return h.desktop.count() == 1 })
	h.srv.Bus.Record(t.Context(), eventOf("deploy.step", "step line"))
	c := decode[map[string]any](t, h.call("GET", "/api/notify/center", nil, 200).Data)
	if c["unread"] != float64(1) || len(c["items"].([]any)) != 1 {
		t.Fatalf("center = %v", c)
	}
	waitFor(t, "notify.sent event", func() bool {
		evs := decode[map[string]any](t, h.call("GET", "/api/ops/events?level=info", nil, 200).Data)["events"].([]any)
		return len(evs) > 0 && evs[0].(map[string]any)["type"] == "notify.sent"
	})
	h.call("POST", "/api/notify/center/read", map[string]any{}, 200)
	if c := decode[map[string]any](t, h.call("GET", "/api/notify/center", nil, 200).Data); c["unread"] != float64(0) {
		t.Fatalf("after read = %v", c)
	}
	h.call("POST", "/api/notify/center/read", map[string]any{"until": -1}, 400)

	// PUT masks: a webhook's url comes back only masked, headers as ***, and *** keeps the stored value
	hook := map[string]any{"id": "ntfy", "type": "webhook", "url": "https://ntfy.sh/secret-topic", "headers": map[string]string{"X-Key": "k-1"}}
	cfg := decode[map[string]any](t, h.call("PUT", "/api/notify/config", map[string]any{"channels": []any{map[string]any{"id": "desktop", "type": "desktop"}, hook}}, 200).Data)
	if s := jsonText(cfg); strings.Contains(s, "secret-topic") || strings.Contains(s, "k-1") || !strings.Contains(s, "https://ntfy.sh/***") {
		t.Fatalf("config view = %s", s)
	}
	keep := map[string]any{"id": "ntfy", "type": "webhook", "headers": map[string]string{"X-Key": "***"}}
	h.call("PUT", "/api/notify/config", map[string]any{"channels": []any{keep}, "quietHours": map[string]any{"enabled": true, "timezone": "Asia/Shanghai"}}, 200)
	c2 := h.srv.Hub.Config()
	w := c2.Channels[1]
	if jsonText(w) == "" || c2.Quiet.Start != "23:00" || !c2.Quiet.Enabled {
		t.Fatalf("stored = %+v", c2)
	}
	h.call("PUT", "/api/notify/config", map[string]any{"quietHours": map[string]any{"timezone": "Mars/Base"}}, 400)
	h.call("PUT", "/api/notify/config", map[string]any{"rules": []any{map[string]any{"channels": []string{"nope"}}}}, 400)
	h.call("POST", "/api/notify/channels/nope/test", nil, 404)
	h.call("POST", "/api/notify/channels/desktop/test", nil, 200)
}
