package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/alert"
	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/store"
)

// Bus is the one way events enter the store: each is stored, fanned out to stream subscribers, and routed as an alert when it is worth one
type Bus struct {
	st  *store.Store
	mu  sync.Mutex
	sub map[chan message]struct{}
	// Alerts receives notifiable events; nil drops them
	Alerts func(context.Context, alert.Alert)
}

type message struct {
	name string
	data []byte
}

func NewBus(st *store.Store) *Bus { return &Bus{st: st, sub: map[chan message]struct{}{}} }

// opsEvent is an event in the Node OpsEvent shape
type opsEvent struct {
	ID      int64           `json:"id"`
	At      int64           `json:"at"`
	Level   notify.Level    `json:"level"`
	Type    string          `json:"type"`
	Service string          `json:"service,omitempty"`
	Group   string          `json:"group,omitempty"`
	Message string          `json:"message"`
	Detail  json.RawMessage `json:"detail,omitempty"`
}

func opsOf(e store.StoredEvent) opsEvent {
	return opsEvent{ID: e.ID, At: e.At.UnixMilli(), Level: e.Level, Type: e.Type, Service: e.Service, Group: e.Group, Message: e.Message, Detail: e.Detail}
}

// notifiable is a warning or error that is not delivery bookkeeping or a per-step deploy line
func notifiable(e event.Event) bool {
	return (e.Level == notify.Warn || e.Level == notify.Error) && !strings.HasPrefix(e.Type, "notify.") && e.Type != "deploy.step"
}

// AppendEvent stores e with its message redacted, then publishes it; it is what the supervisors and the hub write through
func (b *Bus) AppendEvent(ctx context.Context, e event.Event) error {
	e.Message = RedactMessage(e.Message)
	id, err := b.st.AppendEvent(ctx, e)
	if err != nil {
		return err
	}
	data, _ := RedactPayload(opsOf(store.StoredEvent{ID: id, Event: e}))
	b.publish(message{name: "ops", data: data})
	if b.Alerts != nil && notifiable(e) {
		a := alertOf(e)
		go b.Alerts(context.WithoutCancel(ctx), a)
	}
	return nil
}

// Record is AppendEvent for callers with no use for the error
func (b *Bus) Record(ctx context.Context, e event.Event) { _ = b.AppendEvent(ctx, e) }

var kindTitles = map[string]string{
	"crashed": "异常退出", "circuit_open": "熔断", "auto_disabled": "已停用", "start_failed": "启动失败",
	"failed": "失败", "login_failed": "登录失败",
}

func alertOf(e event.Event) alert.Alert {
	subject := e.Service
	if subject == "" {
		var d map[string]any
		_ = json.Unmarshal(e.Detail, &d)
		subject, _ = d["app"].(string)
	}
	action := e.Type[strings.LastIndexByte(e.Type, '.')+1:]
	title := kindTitles[action]
	if title == "" {
		title = e.Type
	}
	if subject != "" {
		title = subject + " " + title
	}
	return alert.Alert{Kind: e.Type, Level: e.Level, Service: e.Service, Title: title, Body: e.Message, Tag: "hx-webx:" + e.Type + ":" + subject}
}

func (b *Bus) publish(m message) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for ch := range b.sub {
		select {
		case ch <- m:
		default:
		}
	}
}

func (b *Bus) subscribe() (chan message, func()) {
	ch := make(chan message, 64)
	b.mu.Lock()
	b.sub[ch] = struct{}{}
	b.mu.Unlock()
	return ch, func() {
		b.mu.Lock()
		delete(b.sub, ch)
		b.mu.Unlock()
	}
}

func (b *Bus) subscribers() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.sub)
}

const (
	streamHeartbeat = 25 * time.Second
	// snapshotEvery is how often the stream re-hashes the snapshot while anyone listens
	snapshotEvery = 2 * time.Second
)

// WatchSnapshot publishes the snapshot's ETag whenever it changes, and only while the stream has subscribers
func (s *Server) WatchSnapshot(ctx context.Context) {
	t := time.NewTicker(snapshotEvery)
	defer t.Stop()
	last := ""
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		if s.Bus.subscribers() == 0 {
			last = ""
			continue
		}
		_, etag, err := s.snapshotBody(ctx)
		if err != nil || etag == last {
			continue
		}
		last = etag
		data, _ := json.Marshal(map[string]string{"etag": etag})
		s.Bus.publish(message{name: "snapshot", data: data})
	}
}

// stream is Server-Sent Events: "ops" for each new event, "snapshot" with the new ETag when GET /api/snapshot would change
func (s *Server) stream(w http.ResponseWriter, r *http.Request) {
	fl, ok := w.(http.Flusher)
	if !ok {
		writeRaw(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "streaming unsupported"})
		return
	}
	ch, cancel := s.Bus.subscribe()
	defer cancel()
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, "retry: 3000\n: connected\n\n")
	fl.Flush()
	beat := time.NewTicker(streamHeartbeat)
	defer beat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-beat.C:
			fmt.Fprint(w, ": ping\n\n")
		case m := <-ch:
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", m.name, m.data)
		}
		fl.Flush()
	}
}
