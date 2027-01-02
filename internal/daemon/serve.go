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
	"github.com/HengXin666/HX-webx/internal/lifecycle"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
	"github.com/HengXin666/HX-webx/internal/webui"
)

const (
	shutdownGrace = 5 * time.Second
	sweepEvery    = 15 * time.Second
	spoolEvery    = 5 * time.Second
)

// Config is what serve needs; a nil Units leaves every unit alone, an empty path writes no file there
type Config struct {
	DataDir string
	Listen  string
	// Socket is a Unix socket path; its directory is made 0700
	Socket string
	// Inherited are listeners from socket activation; a TCP one replaces Listen and a Unix one replaces Socket
	Inherited []net.Listener
	Units     units.Driver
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
	// Version is reported in STATUS= and /api/daemon
	Version string
	// SafeMode opens the store read-only, manages no units and starts nothing
	SafeMode bool
	// Lifecycle locates the quit marker and the lifecycle spool; nil disables both
	Lifecycle *lifecycle.Paths
}

// Serve listens first so liveness answers during migrations, then opens the store, loads auth and turns ready.
// Inherited listeners are served only once ready: clients wait in the socket's backlog instead of meeting a 503.
// It returns after ctx ends or a quit, with the listeners drained and the store closed; managed units keep running
func Serve(ctx context.Context, cfg Config, log *slog.Logger) error {
	ctx, end := context.WithCancel(ctx)
	defer end()
	if cfg.Desktop == nil {
		cfg.Desktop = alert.NotifySend{}
	}
	lock, err := store.Acquire(cfg.DataDir)
	switch {
	case err == nil:
		defer lock.Release()
		if cfg.Lifecycle != nil {
			restored, err := lifecycle.ApplyPendingRestore(ctx, *cfg.Lifecycle)
			if err != nil {
				return fmt.Errorf("rollback restore: %w", err)
			}
			if restored {
				log.Warn("database restored from the pre-upgrade snapshot after a rollback")
			}
		}
	case cfg.SafeMode:
		// Safe mode only reads, so a holder of the lock (a stray daemon, a stuck import) does not keep it down
		log.Warn("safe mode without the data dir lock", "err", err)
	default:
		return err
	}

	var web *webui.Handler
	if cfg.WebRoot != "" {
		// A release without the console still runs the API: a missing panel must not crash-loop the daemon that keeps services up
		if web, err = webui.New(cfg.WebRoot); err != nil {
			log.Warn("console not served", "err", err)
			web = nil
		} else {
			defer web.Close()
		}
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
	// Streams end with baseCtx, so a shutdown drains them instead of waiting out the grace
	baseCtx, endStreams := context.WithCancel(context.Background())
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ConnContext: api.PeerContext,
		BaseContext: func(net.Listener) context.Context { return baseCtx }}
	served := make(chan error, len(lns))
	var addrs []string
	serveOn := func(l bound) {
		go func() { served <- srv.Serve(l) }()
		log.Info("listening", "addr", l.Addr().String(), "inherited", l.inherited)
	}
	for _, l := range lns {
		addrs = append(addrs, l.Addr().String())
		if !l.inherited {
			serveOn(l)
		}
	}
	stop := func() {
		sdNotify(log, "STOPPING=1")
		endStreams()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Warn("shutdown", "err", err)
		}
		for _, l := range lns {
			// An inherited listener may never have been served; the socket unit keeps its own copy and its path
			l.Close()
			if u, ok := l.Addr().(*net.UnixAddr); ok && !l.inherited {
				_ = os.Remove(u.Name)
			}
		}
	}
	r, st, s, err := open(ctx, cfg, addrs, log)
	if err == nil && s != nil && web != nil {
		s.Web = web
	}
	if err != nil {
		stop()
		return err
	}
	defer st.Close()
	if s != nil {
		s.Daemon = &api.DaemonInfo{Version: cfg.Version, SafeMode: cfg.SafeMode, Quit: quitter(cfg.Lifecycle, end, log)}
		h := s.Handler()
		apiH.Store(&h)
		ingestSpool(ctx, cfg.Lifecycle, st.Store, log)
		// An upgrader or rollback keeps writing after this daemon started; pick its last lines up as they come
		go every(ctx, spoolEvery, func() { ingestSpool(ctx, cfg.Lifecycle, st.Store, log) })
	}
	ready.Store(r)
	for _, l := range lns {
		if l.inherited {
			serveOn(l)
		}
	}
	sdNotify(log, "READY=1\nSTATUS="+lifecycle.ReadyStatus(cfg.Version, cfg.SafeMode))
	go watchdog(ctx, st.Store, log)
	if cfg.SafeMode {
		enterSafeMode(ctx, cfg, r.SafeMode, log)
	} else {
		leftSafeMode(cfg)
	}
	log.Info("ready", "version", cfg.Version, "schema", r.Schema, "auth", !cfg.AuthOff, "safeMode", cfg.SafeMode)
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

// openStore is the store the run uses; Store is nil in safe mode when even a read-only open failed
type openStore struct{ *store.Store }

func (o openStore) Close() {
	if o.Store != nil {
		o.Store.Close()
	}
}

// open opens the store and builds the API. Safe mode never fails here: without a readable store it serves health alone
func open(ctx context.Context, cfg Config, addrs []string, log *slog.Logger) (*readiness, openStore, *api.Server, error) {
	if cfg.SafeMode {
		cfg.Units = nil
		r := &readiness{SafeMode: "the daemon kept failing; read-only until hx-webxd start"}
		st, err := store.OpenReadOnly(ctx, store.DBPath(cfg.DataDir))
		if err != nil {
			r.SafeMode += "; store unreadable: " + err.Error()
			r.Units = "not managed in safe mode"
			return r, openStore{}, nil, nil
		}
		r.Schema, r.ReadOnly = st.Version(), "safe mode"
		s, err := build(ctx, cfg, st, addrs, r, log)
		if err != nil {
			r.SafeMode += "; API unavailable: " + err.Error()
			return r, openStore{st}, nil, nil
		}
		return r, openStore{st}, s, nil
	}
	st, err := store.Open(ctx, cfg.DataDir)
	if err != nil {
		return nil, openStore{}, nil, fmt.Errorf("open store: %w", err)
	}
	r := &readiness{Schema: st.Version(), ReadOnly: st.ReadOnly}
	if st.ReadOnly != "" {
		log.Warn("store is read-only", "reason", st.ReadOnly)
	}
	s, err := build(ctx, cfg, st, addrs, r, log)
	if err != nil {
		st.Close()
		return nil, openStore{}, nil, err
	}
	return r, openStore{st}, s, nil
}

// bound is a listener and whether systemd handed it over
type bound struct {
	net.Listener
	inherited bool
}

func listen(cfg Config) ([]bound, error) {
	var lns []bound
	closeAll := func() {
		for _, l := range lns {
			l.Close()
		}
	}
	haveTCP, haveUnix := false, false
	for _, l := range cfg.Inherited {
		switch l.Addr().(type) {
		case *net.TCPAddr:
			haveTCP = true
		case *net.UnixAddr:
			haveUnix = true
		}
		lns = append(lns, bound{l, true})
	}
	if cfg.Listen != "" && !haveTCP {
		ln, err := net.Listen("tcp", cfg.Listen)
		// Safe mode takes the port over from the socket unit systemd is stopping; give it a moment to let go
		for i := 0; err != nil && cfg.SafeMode && i < 20; i++ {
			time.Sleep(250 * time.Millisecond)
			ln, err = net.Listen("tcp", cfg.Listen)
		}
		if err != nil {
			closeAll()
			return nil, fmt.Errorf("listen: %w", err)
		}
		lns = append(lns, bound{ln, false})
	}
	if cfg.Socket != "" && !haveUnix {
		ln, err := listenUnix(cfg.Socket)
		if err != nil {
			closeAll()
			return nil, err
		}
		lns = append(lns, bound{ln, false})
	}
	if len(lns) == 0 {
		return nil, errors.New("nothing to listen on: give --listen, --socket or both")
	}
	return lns, nil
}

func listenUnix(path string) (net.Listener, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	// A socket left by a killed daemon is stale: the data-dir lock already proved no other daemon runs
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, fmt.Errorf("listen: %w", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		ln.Close()
		return nil, err
	}
	return ln, nil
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
	// SafeMode says why the daemon runs in safe mode; empty when it does not
	SafeMode string `json:"safeMode,omitempty"`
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
