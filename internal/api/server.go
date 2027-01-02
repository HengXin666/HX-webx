// Package api is hx-webxd's HTTP surface: the Node server's /api contract, /proxy, panel auth and the live event stream;
// see .agents/notes/implemented/architecture/2027-01-02-api-compat-layer.md
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/alert"
	"github.com/HengXin666/HX-webx/internal/appmgr"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
)

// Version is what /api/info and the snapshot report
const Version = "0.5.0"

// Config wires a Server; Services, Apps and Units are nil when units are not managed
type Config struct {
	Store    *store.Store
	Auth     *Auth
	Hub      *alert.Hub
	Bus      *Bus
	Services *supervise.Supervisor
	Apps     *supervise.Supervisor
	Units    units.Driver
	// UnitsReason says why units are not managed; empty when they are
	UnitsReason string
	// AppMgr registers and updates apps; nil answers its routes 503 with AppMgrReason
	AppMgr       *appmgr.Manager
	AppMgrReason string
	// Web serves the console for every path outside /api and /proxy; nil answers those 404 JSON
	Web         http.Handler
	KillEnabled bool
	DataDir     string
	Listen      []string
	Log         *slog.Logger
	Now         func() time.Time
	// Daemon answers /api/daemon; nil when the daemon's lifecycle is not wired
	Daemon *DaemonInfo
}

// Server answers /api, /proxy and the login endpoints
type Server struct {
	Config
	st        *store.Store
	auth      *Auth
	health    *Health
	broker    *broker
	startedAt time.Time
	// mu serializes read-modify-write of declarations
	mu      sync.Mutex
	mgrMu   sync.Mutex
	deploys sync.Map
}

func New(c Config) *Server {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Log == nil {
		c.Log = slog.New(slog.DiscardHandler)
	}
	return &Server{Config: c, st: c.Store, auth: c.Auth, health: newHealth(c.Now), broker: newBroker(), startedAt: c.Now()}
}

func (s *Server) now() time.Time { return s.Now() }

// Reload hands the stored declarations to the supervisors; what they know about entries that stay is kept
func (s *Server) Reload(ctx context.Context) error {
	if s.Services == nil {
		return nil
	}
	svcs, err := s.st.Services(ctx)
	if err != nil {
		return err
	}
	var se []supervise.Entry
	for _, sv := range svcs {
		if e, ok := supervise.ServiceEntry(sv); ok {
			se = append(se, e)
		}
	}
	if err := s.Services.Load(ctx, se); err != nil {
		return err
	}
	apps, err := s.st.Apps(ctx)
	if err != nil {
		return err
	}
	ae := make([]supervise.Entry, 0, len(apps))
	for _, a := range apps {
		ae = append(ae, supervise.AppEntry(a))
	}
	return s.Apps.Load(ctx, ae)
}

// Handler is every route behind the guard
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	s.authRoutes(mux)
	s.serviceRoutes(mux)
	s.groupRoutes(mux)
	s.appRoutes(mux)
	s.appMgrRoutes(mux)
	s.credentialRoutes(mux)
	s.notifyRoutes(mux)
	s.opsRoutes(mux)
	s.daemonRoutes(mux)
	mux.HandleFunc("GET /api/snapshot", s.snapshot)
	mux.HandleFunc("GET /api/stream", s.stream)
	mux.Handle("/proxy/{name}/", http.HandlerFunc(s.proxy))
	mux.HandleFunc("/proxy/{name}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/proxy/"+r.PathValue("name")+"/", http.StatusFound)
	})
	mux.HandleFunc("GET /api/services/{name}/icon", s.icon)
	mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { writeRaw(w, http.StatusOK, map[string]bool{"ok": true}) })
	mux.HandleFunc("/api/reminders", gone)
	mux.HandleFunc("/api/reminders/", gone)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if s.Web != nil && !apiPath(r.URL.Path) {
			s.Web.ServeHTTP(w, r)
			return
		}
		writeRaw(w, http.StatusNotFound, map[string]any{"ok": false, "error": "未找到: " + r.Method + " " + r.URL.Path})
	})
	return s.guard(mux)
}

// apiPath is a path the console never owns: an unknown /api or /proxy route stays a JSON 404 for agents
func apiPath(p string) bool {
	for _, prefix := range []string{"/api", "/proxy"} {
		if p == prefix || strings.HasPrefix(p, prefix+"/") {
			return true
		}
	}
	return false
}

func gone(w http.ResponseWriter, _ *http.Request) {
	writeRaw(w, http.StatusGone, map[string]any{"ok": false, "error": "定时提醒已移到 HX-Island, hx-webxd 不再提供 /api/reminders"})
}

// httpError carries a status to the response; any other error is a 500
type httpError struct {
	status int
	msg    string
}

func (e httpError) Error() string { return e.msg }

func fail(status int, format string, args ...any) error {
	return httpError{status, fmt.Sprintf(format, args...)}
}

func statusOf(err error) int {
	var he httpError
	var re errRedacted
	switch {
	case errors.As(err, &he):
		return he.status
	case errors.As(err, &re):
		return http.StatusBadRequest
	case errors.Is(err, store.ErrReadOnly):
		return http.StatusServiceUnavailable
	case errors.Is(err, supervise.ErrUnknown), errors.Is(err, store.ErrNotFound):
		return http.StatusNotFound
	}
	return http.StatusInternalServerError
}

// handle runs fn and answers {ok, data} or {ok: false, error}, redacted either way
func (s *Server) handle(fn func(*http.Request) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := fn(r)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		writeAPI(w, http.StatusOK, map[string]any{"ok": true, "data": data})
	}
}

func (s *Server) writeErr(w http.ResponseWriter, err error) {
	status := statusOf(err)
	if status == http.StatusInternalServerError {
		s.Log.Warn("request failed", "err", RedactMessage(err.Error()))
	}
	writeAPI(w, status, map[string]any{"ok": false, "error": RedactMessage(err.Error())})
}

// writeAPI answers through redaction: commands, argv and env never leave /api in the clear, whoever asks
func writeAPI(w http.ResponseWriter, status int, v any) {
	b, err := RedactPayload(v)
	if err != nil {
		status, b = http.StatusInternalServerError, []byte(`{"ok":false,"error":"encode failed"}`)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(append(b, '\n'))
}

func writeRaw(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

const bodyLimit = 256 << 10

// readBody decodes a JSON object body; an empty body is an empty object
func readBody(r *http.Request) (map[string]any, error) {
	b, err := io.ReadAll(io.LimitReader(r.Body, bodyLimit+1))
	if err != nil {
		return nil, fail(http.StatusBadRequest, "读取请求体失败")
	}
	if len(b) > bodyLimit {
		return nil, fail(http.StatusRequestEntityTooLarge, "请求体超过 256kb")
	}
	out := map[string]any{}
	if len(b) == 0 {
		return out, nil
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, fail(http.StatusBadRequest, "请求体不是合法 JSON")
	}
	obj, ok := v.(map[string]any)
	if !ok {
		return nil, fail(http.StatusBadRequest, "请求体必须是 JSON 对象")
	}
	return obj, nil
}

// service reads one declared service by its URL name, case-insensitively as Node did
func (s *Server) service(ctx context.Context, raw string) (service.Service, error) {
	name := normalizeName(raw)
	svcs, err := s.st.Services(ctx)
	if err != nil {
		return service.Service{}, err
	}
	for _, sv := range svcs {
		if strings.EqualFold(string(sv.Name), name) {
			return sv, nil
		}
	}
	return service.Service{}, fail(http.StatusNotFound, "服务不存在: %s", raw)
}

func ms(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UnixMilli()
}
