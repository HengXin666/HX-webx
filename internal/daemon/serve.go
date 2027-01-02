// Package daemon runs hx-webxd serve: the store behind an HTTP listener
package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/units"
)

const shutdownGrace = 5 * time.Second

// Serve listens first so liveness answers during migrations, then opens the store and turns ready;
// It returns after ctx ends, with the listener drained and the store closed; a store that cannot open ends it with an error
// Config is what serve needs; a nil Units leaves every unit alone
type Config struct {
	DataDir string
	Listen  string
	Units   units.Driver
	// UnitDir is where slice files go; empty writes none
	UnitDir string
}

func Serve(ctx context.Context, cfg Config, log *slog.Logger) error {
	dataDir, listen := cfg.DataDir, cfg.Listen
	lock, err := store.Acquire(dataDir)
	if err != nil {
		return err
	}
	defer lock.Release()

	ln, err := net.Listen("tcp", listen)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	var ready atomic.Pointer[readiness]
	var mgr atomic.Pointer[manager]
	var opened atomic.Pointer[store.Store]
	mux := routes(&ready)
	controlRoutes(mux, &mgr, &opened)
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	log.Info("listening", "addr", ln.Addr().String())

	stop := func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Warn("shutdown", "err", err)
		}
	}
	st, err := store.Open(ctx, dataDir)
	if err != nil {
		stop()
		return fmt.Errorf("open store: %w", err)
	}
	defer st.Close()
	opened.Store(st)
	r := &readiness{Schema: st.Version(), ReadOnly: st.ReadOnly}
	if st.ReadOnly != "" {
		log.Warn("store is read-only", "reason", st.ReadOnly)
	}
	switch {
	case cfg.Units == nil:
		r.Units = "not managed by this run"
	case st.ReadOnly != "":
		r.Units = "not managed while the store is read-only"
	default:
		// Managed units outlive this process: nothing below stops them when ctx ends
		if m, err := startManager(ctx, st, cfg.Units, cfg.UnitDir, log); err != nil {
			r.Units = err.Error()
			log.Warn("units not managed", "err", err)
		} else {
			mgr.Store(m)
		}
	}
	ready.Store(r)
	log.Info("ready", "db", st.Path(), "schema", st.Version())

	select {
	case <-ctx.Done():
		stop()
		log.Info("stopped")
		return nil
	case err := <-served:
		return fmt.Errorf("http server: %w", err)
	}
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
