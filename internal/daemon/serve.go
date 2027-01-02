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
)

const shutdownGrace = 5 * time.Second

// Serve listens first so liveness answers during migrations, then opens the store and turns ready;
// It returns after ctx ends, with the listener drained and the store closed; a store that cannot open ends it with an error
func Serve(ctx context.Context, dataDir, listen string, log *slog.Logger) error {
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
	srv := &http.Server{Handler: routes(&ready), ReadHeaderTimeout: 5 * time.Second}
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
	ready.Store(&readiness{Schema: st.Version(), ReadOnly: st.ReadOnly})
	if st.ReadOnly != "" {
		log.Warn("store is read-only", "reason", st.ReadOnly)
	}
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
}

func routes(ready *atomic.Pointer[readiness]) http.Handler {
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
