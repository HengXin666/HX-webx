// Package daemon runs hx-webxd serve: the store and the API behind a loopback listener and a Unix socket
package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/HengXin666/HX-webx/internal/alert"
	"github.com/HengXin666/HX-webx/internal/api"
	"github.com/HengXin666/HX-webx/internal/appmgr"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
	"github.com/HengXin666/HX-webx/internal/webui"
)

const (
	shutdownGrace = 5 * time.Second
	sweepEvery    = 15 * time.Second
)

// Config is what serve needs; a nil Units leaves every unit alone, an empty path writes no file there
type Config struct {
	DataDir string
	Listen  string
	// Socket is a Unix socket path; its directory is made 0700
	Socket string
	Units  units.Driver
	// UnitDir is where slice files go
	UnitDir string
	Tokens  api.Files
	// AuthOff is the HX_WEBX_AUTH=off escape hatch
	AuthOff     bool
	KillEnabled bool
	// Desktop shows notifications; nil uses notify-send
	Desktop alert.Desktop
	// WebRoot is the built console (web/dist); empty serves no console
	WebRoot string
	// AppMgr configures the app manager behind /api/apps/scan and friends; nil leaves those routes 503
	AppMgr *appmgr.Config
}

// Serve listens first so liveness answers during migrations, then opens the store, loads auth and turns ready.
// It returns after ctx ends, with the listeners drained and the store closed; managed units keep running
func Serve(ctx context.Context, cfg Config, log *slog.Logger) error {
	lock, err := store.Acquire(cfg.DataDir)
	if err != nil {
		return err
	}
	defer lock.Release()

	var web *webui.Handler
	if cfg.WebRoot != "" {
		if web, err = webui.New(cfg.WebRoot); err != nil {
			return err
		}
		defer web.Close()
	}
	lns, err := listen(cfg)
	if err != nil {
		return err
	}
	var ready atomic.Pointer[readiness]
	var apiH atomic.Pointer[http.Handler]
	mux := routes(&ready)
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if h := apiH.Load(); h != nil {
			(*h).ServeHTTP(w, r)
			return
		}
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "starting; see /health/ready"})
	}))
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ConnContext: api.PeerContext}
	served := make(chan error, len(lns))
	var addrs []string
	for _, ln := range lns {
		go func(ln net.Listener) { served <- srv.Serve(ln) }(ln)
		addrs = append(addrs, ln.Addr().String())
		log.Info("listening", "addr", ln.Addr().String())
	}
	stop := func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Warn("shutdown", "err", err)
		}
		if cfg.Socket != "" {
			_ = os.Remove(cfg.Socket)
		}
	}
	st, err := store.Open(ctx, cfg.DataDir)
	if err != nil {
		stop()
		return fmt.Errorf("open store: %w", err)
	}
	defer st.Close()
	r := &readiness{Schema: st.Version(), ReadOnly: st.ReadOnly}
	if st.ReadOnly != "" {
		log.Warn("store is read-only", "reason", st.ReadOnly)
	}
	s, err := build(ctx, cfg, st, addrs, r, log)
	if err == nil && web != nil {
		s.Web = web
	}
	if err != nil {
		stop()
		return err
	}
	h := s.Handler()
	apiH.Store(&h)
	ready.Store(r)
	log.Info("ready", "db", st.Path(), "schema", st.Version(), "auth", !cfg.AuthOff)
	if cfg.AuthOff {
		log.Warn("auth is off: anyone who reaches the listeners can start and stop processes; HX_WEBX_AUTH=off is for troubleshooting only")
	}
	select {
	case <-ctx.Done():
		stop()
		log.Info("stopped")
		return nil
	case err := <-served:
		stop()
		return fmt.Errorf("http server: %w", err)
	}
}

func listen(cfg Config) ([]net.Listener, error) {
	var lns []net.Listener
	closeAll := func() {
		for _, l := range lns {
			l.Close()
		}
	}
	if cfg.Listen != "" {
		ln, err := net.Listen("tcp", cfg.Listen)
		if err != nil {
			return nil, fmt.Errorf("listen: %w", err)
		}
		lns = append(lns, ln)
	}
	if cfg.Socket != "" {
		if err := os.MkdirAll(filepath.Dir(cfg.Socket), 0o700); err != nil {
			closeAll()
			return nil, err
		}
		// A socket left by a killed daemon is stale: the data-dir lock already proved no other daemon runs
		if err := os.Remove(cfg.Socket); err != nil && !errors.Is(err, os.ErrNotExist) {
			closeAll()
			return nil, err
		}
		ln, err := net.Listen("unix", cfg.Socket)
		if err != nil {
			closeAll()
			return nil, fmt.Errorf("listen: %w", err)
		}
		if err := os.Chmod(cfg.Socket, 0o600); err != nil {
			ln.Close()
			closeAll()
			return nil, err
		}
		lns = append(lns, ln)
	}
	if len(lns) == 0 {
		return nil, errors.New("nothing to listen on: give --listen, --socket or both")
	}
	return lns, nil
}

// build loads auth and the notify config, wires bus, hub and supervisors, and adopts running units
func build(ctx context.Context, cfg Config, st *store.Store, addrs []string, r *readiness, log *slog.Logger) (*api.Server, error) {
	var auth *api.Auth
	if st.ReadOnly != "" {
		a, err := st.Auth(ctx)
		if err != nil || a == nil {
			return nil, fmt.Errorf("read-only store has no login: %v", err)
		}
		auth = api.NewAuth(*a, "", !cfg.AuthOff)
	} else {
		a, initial, err := api.LoadAuth(ctx, st, cfg.Tokens, !cfg.AuthOff)
		if err != nil {
			return nil, fmt.Errorf("load auth: %w", err)
		}
		if initial != "" {
			log.Warn("first run: initial panel password written; read it once and delete the file", "file", initial)
		}
		auth = a
	}
	nc, err := st.Notify(ctx)
	if err != nil {
		log.Warn("notify config unreadable, using defaults", "err", err)
		nc = nil
	}
	conf := alert.DefaultConfig(time.Now())
	if nc != nil {
		conf = *nc
	}
	bus := api.NewBus(st)
	desktop := cfg.Desktop
	if desktop == nil {
		desktop = alert.NotifySend{}
	}
	hub := alert.NewHub(conf, alert.Options{
		Save:    func(ctx context.Context, c notify.Config) error { return st.Apply(ctx, store.Batch{Notify: &c}) },
		Record:  bus.Record,
		Desktop: desktop,
	})
	bus.Alerts = func(ctx context.Context, a alert.Alert) { hub.Dispatch(ctx, a) }
	c := api.Config{Store: st, Auth: auth, Hub: hub, Bus: bus, KillEnabled: cfg.KillEnabled, DataDir: cfg.DataDir, Listen: addrs, Log: log}
	switch {
	case cfg.Units == nil:
		r.Units = "not managed by this run"
	case st.ReadOnly != "":
		r.Units = "not managed while the store is read-only"
	default:
		svc, app, err := supervisors(ctx, records{st: st, bus: bus}, cfg.Units, cfg.UnitDir, log)
		if err != nil {
			r.Units = err.Error()
			log.Warn("units not managed", "err", err)
		} else {
			c.Services, c.Apps, c.Units = svc, app, cfg.Units
		}
	}
	c.UnitsReason = r.Units
	c.AppMgr, c.AppMgrReason = appManager(cfg, c, st, log)
	s := api.New(c)
	if c.Services != nil {
		if err := s.Reload(ctx); err != nil {
			return nil, err
		}
		// Managed units outlive this process: nothing below stops them when ctx ends
		for _, sup := range []*supervise.Supervisor{c.Services, c.Apps} {
			if err := sup.Adopt(ctx); err != nil {
				return nil, fmt.Errorf("adopt: %w", err)
			}
			go tickLoop(ctx, sup, log)
		}
	}
	go s.WatchSnapshot(ctx)
	if st.ReadOnly == "" {
		go every(ctx, sweepEvery, func() { s.Sweep(ctx) })
	}
	return s, nil
}

// appManager builds the manager on the daemon's own store, restarting through the same systemd driver as the supervisors
func appManager(cfg Config, c api.Config, st *store.Store, log *slog.Logger) (*appmgr.Manager, string) {
	switch {
	case cfg.AppMgr == nil:
		return nil, "not configured by this run"
	case st.ReadOnly != "":
		return nil, "the store is read-only"
	}
	mc := *cfg.AppMgr
	if u, ok := c.Units.(appmgr.Units); ok && c.Apps != nil {
		mc.Units = u
	}
	m, err := appmgr.New(mc, st)
	if err != nil {
		log.Warn("app manager off", "err", err)
		return nil, err.Error()
	}
	return m, ""
}

type readiness struct {
	Schema   int    `json:"schema"`
	ReadOnly string `json:"readOnly,omitempty"`
	// Units says why units are not managed; empty when they are
	Units string `json:"units,omitempty"`
}

func routes(ready *atomic.Pointer[readiness]) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health/live", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{"live": true})
	})
	mux.HandleFunc("GET /health/ready", func(w http.ResponseWriter, _ *http.Request) {
		r := ready.Load()
		if r == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]bool{"ready": false})
			return
		}
		writeJSON(w, http.StatusOK, struct {
			Ready bool `json:"ready"`
			*readiness
		}{true, r})
	})
	return mux
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
