package alert

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
)

const (
	// DedupeWindow drops a repeat of the same tag on one channel
	DedupeWindow = 60 * time.Second
	// PerMinute caps deliveries per channel; what it drops is summed into that channel's next delivery
	PerMinute      = 6
	webhookTimeout = 5 * time.Second
)

// Desktop shows a notification in the owner's session
type Desktop interface {
	Send(ctx context.Context, title, body, urgency string) error
	// Available says whether Send can work, and why not
	Available() (bool, string)
}

// Result is one channel's outcome
type Result struct {
	Channel     string `json:"channel"`
	OK          bool   `json:"ok"`
	Status      int    `json:"status,omitempty"`
	Reason      string `json:"reason,omitempty"`
	Deduped     bool   `json:"deduped,omitempty"`
	RateLimited bool   `json:"rateLimited,omitempty"`
}

// Hub holds the notify config and delivers alerts; every outcome, suppression included, is recorded as a notify.* event
type Hub struct {
	mu      sync.Mutex
	cfg     notify.Config
	save    func(context.Context, notify.Config) error
	record  func(context.Context, event.Event)
	desktop Desktop
	client  *http.Client
	now     func() time.Time
	gates   map[string]*gate
	dropped map[string]int
}

type gate struct {
	lastSent map[string]time.Time
	recent   []time.Time
}

// Options wire a Hub; Now and Client take defaults when nil
type Options struct {
	Save    func(context.Context, notify.Config) error
	Record  func(context.Context, event.Event)
	Desktop Desktop
	Client  *http.Client
	Now     func() time.Time
}

func NewHub(cfg notify.Config, o Options) *Hub {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Client == nil {
		o.Client = &http.Client{Timeout: webhookTimeout}
	}
	if o.Record == nil {
		o.Record = func(context.Context, event.Event) {}
	}
	return &Hub{cfg: cfg, save: o.Save, record: o.Record, desktop: o.Desktop, client: o.Client, now: o.Now, gates: map[string]*gate{}, dropped: map[string]int{}}
}

func (h *Hub) Config() notify.Config {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cfg
}

// Replace stores a new config; the read cursor stays where it is
func (h *Hub) Replace(ctx context.Context, c notify.Config) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	c.LastReadAt = h.cfg.LastReadAt
	if h.save != nil {
		if err := h.save(ctx, c); err != nil {
			return err
		}
	}
	h.cfg = c
	return nil
}

// MarkRead moves the read cursor forward to until, never past now and never back
func (h *Hub) MarkRead(ctx context.Context, until time.Time) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	if now := h.now(); until.After(now) {
		until = now
	}
	if !until.After(h.cfg.LastReadAt) {
		return nil
	}
	next := h.cfg
	next.LastReadAt = until
	if h.save != nil {
		if err := h.save(ctx, next); err != nil {
			return err
		}
	}
	h.cfg = next
	return nil
}

func (h *Hub) QuietNow() bool {
	return InQuiet(h.Config().Quiet, h.now())
}

// DesktopAvailable reports the desktop channel's health
func (h *Hub) DesktopAvailable() (bool, string) {
	if h.desktop == nil {
		return false, "没有桌面通知通道"
	}
	return h.desktop.Available()
}

func (h *Hub) channel(id string) notify.Channel {
	for _, ch := range h.Config().Channels {
		if ch.ChannelID() == id {
			return ch
		}
	}
	return nil
}

// Dispatch routes an alert; quiet hours hold back everything but errors when allowErrors is on
func (h *Hub) Dispatch(ctx context.Context, a Alert) []Result {
	cfg, at := h.Config(), h.now()
	routes := Route(cfg, a)
	skip := func(why string, detail map[string]any) []Result {
		detail["kind"] = a.Kind
		h.emit(ctx, notify.Info, "notify.skipped", a.Service, a.Title+" — 未发送: "+why, detail)
		return nil
	}
	if len(routes) == 0 {
		return skip("没有匹配的通知路由", map[string]any{})
	}
	if q := cfg.Quiet; InQuiet(q, at) && !(q.AllowErrors && a.Level == notify.Error) {
		return skip(fmt.Sprintf("免打扰时段 %s-%s", q.Start, q.End), map[string]any{"channels": strings.Join(routes, ",")})
	}
	out := make([]Result, 0, len(routes))
	for _, id := range routes {
		if ch := h.channel(id); ch != nil {
			out = append(out, h.deliver(ctx, ch, a, at, false))
		}
	}
	return out
}

// Test sends a fixed message through one channel, ignoring rules, quiet hours and limits; ok is false for an unknown id
func (h *Hub) Test(ctx context.Context, id string) (Result, bool) {
	ch := h.channel(id)
	if ch == nil {
		return Result{}, false
	}
	name := id
	if w, isHook := ch.(notify.Webhook); isHook {
		name = w.Name
	} else if d, isDesk := ch.(notify.Desktop); isDesk {
		name = d.Name
	}
	at := h.now()
	a := Alert{Kind: "notify.test", Level: notify.Info, Title: "HX-WebX 通知渠道测试",
		Body: fmt.Sprintf("渠道「%s」可用。收到这条说明服务出事时你能被通知到。", name), Tag: fmt.Sprintf("hx-webx:test:%s:%d", id, at.UnixMilli())}
	return h.deliver(ctx, ch, a, at, true), true
}

// admit applies dedupe and the per-minute limit, and returns the pending rate-limit count to append
func (h *Hub) admit(id string, a Alert, at time.Time) (Result, int, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	g := h.gates[id]
	if g == nil {
		g = &gate{lastSent: map[string]time.Time{}}
		h.gates[id] = g
	}
	if last, ok := g.lastSent[a.Tag]; ok && at.Sub(last) < DedupeWindow {
		return Result{Channel: id, Deduped: true, Reason: fmt.Sprintf("%ds 内已发过同类通知", int(DedupeWindow.Seconds()))}, 0, false
	}
	kept := g.recent[:0]
	for _, t := range g.recent {
		if at.Sub(t) < time.Minute {
			kept = append(kept, t)
		}
	}
	g.recent = kept
	if len(g.recent) >= PerMinute {
		h.dropped[id]++
		return Result{Channel: id, RateLimited: true, Reason: fmt.Sprintf("已达到每分钟 %d 条上限", PerMinute)}, 0, false
	}
	return Result{}, h.dropped[id], true
}

func (h *Hub) sent(id string, a Alert, at time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	g := h.gates[id]
	g.lastSent[a.Tag] = at
	g.recent = append(g.recent, at)
	delete(h.dropped, id)
}

func (h *Hub) deliver(ctx context.Context, ch notify.Channel, a Alert, at time.Time, test bool) Result {
	id := ch.ChannelID()
	r, before := Result{Channel: id}, 0
	if !test {
		var ok bool
		if r, before, ok = h.admit(id, a, at); !ok {
			h.recordOutcome(ctx, ch, a, r, test, 0)
			return r
		}
	}
	body := a.Body
	if before > 0 {
		body += fmt.Sprintf("\n(另有 %d 条通知因限流未送达, 见面板通知中心)", before)
	}
	switch c := ch.(type) {
	case notify.Desktop:
		r = Result{Channel: id, OK: true}
		if h.desktop == nil {
			r = Result{Channel: id, Reason: "没有桌面通知通道"}
		} else if err := h.desktop.Send(ctx, a.Title, body, urgency(a.Level)); err != nil {
			r = Result{Channel: id, Reason: err.Error()}
		}
	case notify.Webhook:
		r = h.post(ctx, c, a, body, at)
	}
	if r.OK && !test {
		h.sent(id, a, at)
	}
	h.recordOutcome(ctx, ch, a, r, test, before)
	return r
}

func urgency(l notify.Level) string {
	switch l {
	case notify.Error:
		return "critical"
	case notify.Warn:
		return "normal"
	}
	return "low"
}

func (h *Hub) post(ctx context.Context, w notify.Webhook, a Alert, body string, at time.Time) Result {
	a.Body = body
	v := templateValues(a, at)
	var payload *bytes.Reader
	if w.Method != http.MethodGet {
		payload = bytes.NewReader([]byte(renderBody(w.BodyTemplate, v)))
	}
	ctx, cancel := context.WithTimeout(ctx, webhookTimeout)
	defer cancel()
	var req *http.Request
	var err error
	if payload != nil {
		req, err = http.NewRequestWithContext(ctx, w.Method, renderURL(w.URL, v), payload)
	} else {
		req, err = http.NewRequestWithContext(ctx, w.Method, renderURL(w.URL, v), nil)
	}
	if err != nil {
		return Result{Channel: w.ID, Reason: "请求失败: 地址无效"}
	}
	req.Header.Set("Content-Type", "application/json")
	for k, val := range w.Headers {
		req.Header.Set(k, val)
	}
	res, err := h.client.Do(req)
	if err != nil {
		// The URL may hold a token, so the error names the failure, never the address
		var reason = "连接失败"
		if errors.Is(err, context.DeadlineExceeded) {
			reason = "超时"
		}
		return Result{Channel: w.ID, Reason: "请求失败: " + reason}
	}
	res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return Result{Channel: w.ID, Status: res.StatusCode, Reason: fmt.Sprintf("HTTP %d", res.StatusCode)}
	}
	return Result{Channel: w.ID, OK: true, Status: res.StatusCode}
}

func (h *Hub) recordOutcome(ctx context.Context, ch notify.Channel, a Alert, r Result, test bool, digested int) {
	where := "桌面通知"
	if w, ok := ch.(notify.Webhook); ok {
		where = "webhook「" + w.Name + "」"
	}
	detail := map[string]any{"urgency": urgency(a.Level), "channel": ch.ChannelID(), "kind": a.Kind}
	if test {
		detail["test"] = true
	}
	switch {
	case r.OK:
		if digested > 0 {
			detail["digested"] = digested
		}
		h.emit(ctx, notify.Info, "notify.sent", a.Service, "已发送"+where+": "+a.Title, detail)
	case r.Deduped:
		h.emit(ctx, notify.Info, "notify.skipped", a.Service, a.Title+" — "+where+"未送达: "+r.Reason, detail)
	default:
		h.emit(ctx, notify.Warn, "notify.failed", a.Service, a.Title+" — "+where+"未送达: "+r.Reason, detail)
	}
}

func (h *Hub) emit(ctx context.Context, level notify.Level, typ, service, msg string, detail map[string]any) {
	d, _ := json.Marshal(detail)
	h.record(ctx, event.Event{At: h.now(), Level: level, Type: typ, Service: service, Message: msg, Detail: d})
}

// NotifySend shows notifications with notify-send in the daemon's own session environment
type NotifySend struct{}

func (NotifySend) Available() (bool, string) {
	if _, err := exec.LookPath("notify-send"); err != nil {
		return false, "没有 notify-send"
	}
	if os.Getenv("DBUS_SESSION_BUS_ADDRESS") != "" {
		return true, ""
	}
	if rt := os.Getenv("XDG_RUNTIME_DIR"); rt != "" {
		if _, err := os.Stat(filepath.Join(rt, "bus")); err == nil {
			return true, ""
		}
	}
	return false, "没有会话 D-Bus (DBUS_SESSION_BUS_ADDRESS 与 $XDG_RUNTIME_DIR/bus 都不在)"
}

func (n NotifySend) Send(ctx context.Context, title, body, urgency string) error {
	if ok, why := n.Available(); !ok {
		return errors.New(why)
	}
	icon := map[string]string{"critical": "dialog-error", "low": "dialog-information"}[urgency]
	if icon == "" {
		icon = "dialog-warning"
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "notify-send", "-u", urgency, "-a", "HX-WebX", "-i", icon, "--", title, body)
	if out, err := cmd.CombinedOutput(); err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return errors.New("notify-send: " + msg)
	}
	return nil
}
