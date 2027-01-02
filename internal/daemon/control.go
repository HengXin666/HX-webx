package daemon

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strconv"
	"sync/atomic"

	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
)

// controlRoutes is a loopback-only surface for driving units until the API lands; its paths are not a stable contract
func controlRoutes(mux *http.ServeMux, mgr *atomic.Pointer[manager], st *atomic.Pointer[store.Store]) {
	guard := func(h func(http.ResponseWriter, *http.Request, *manager)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if host, _, err := net.SplitHostPort(r.RemoteAddr); err != nil || !net.ParseIP(host).IsLoopback() {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "loopback only"})
				return
			}
			m := mgr.Load()
			if m == nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "units are not managed; see /health/ready"})
				return
			}
			h(w, r, m)
		}
	}
	mux.HandleFunc("GET /units", guard(func(w http.ResponseWriter, r *http.Request, m *manager) {
		svcs, err := m.services.Statuses(r.Context())
		if err != nil {
			writeErr(w, err)
			return
		}
		apps, err := m.apps.Statuses(r.Context())
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"services": svcs, "apps": apps})
	}))
	mux.HandleFunc("POST /units/{kind}/{key}/{action}", guard(func(w http.ResponseWriter, r *http.Request, m *manager) {
		sup := m.services
		switch r.PathValue("kind") {
		case "service":
		case "app":
			sup = m.apps
		default:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "kind must be service or app"})
			return
		}
		key := r.PathValue("key")
		ctx := context.WithoutCancel(r.Context())
		var res any
		var err error
		switch r.PathValue("action") {
		case "start":
			res, err = sup.Start(ctx, key)
		case "restart":
			res, err = sup.Restart(ctx, key)
		case "stop":
			err = sup.Stop(ctx, key)
		case "kill":
			err = sup.Kill(ctx, key)
		default:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "action must be start, stop, restart or kill"})
			return
		}
		if err != nil {
			writeErr(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "result": res})
	}))
	mux.HandleFunc("POST /groups/{name}/{action}", guard(func(w http.ResponseWriter, r *http.Request, m *manager) {
		members, ok := m.groups[service.Name(r.PathValue("name"))]
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such group"})
			return
		}
		ctx := context.WithoutCancel(r.Context())
		switch r.PathValue("action") {
		case "start":
			writeJSON(w, http.StatusOK, m.services.StartGroup(ctx, members))
		case "stop":
			writeJSON(w, http.StatusOK, m.services.StopGroup(ctx, members))
		default:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "action must be start or stop"})
		}
	}))
	mux.HandleFunc("GET /events", guard(func(w http.ResponseWriter, r *http.Request, _ *manager) {
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		if limit <= 0 || limit > 500 {
			limit = 50
		}
		evs, err := st.Load().Events(r.Context(), limit)
		if err != nil {
			writeErr(w, err)
			return
		}
		out := make([]map[string]any, len(evs))
		for i, e := range evs {
			out[i] = map[string]any{"at": e.At.UnixMilli(), "level": e.Level, "type": e.Type, "service": e.Service, "message": e.Message, "detail": e.Detail}
		}
		writeJSON(w, http.StatusOK, out)
	}))
}

func writeErr(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	if errors.Is(err, supervise.ErrUnknown) {
		status = http.StatusNotFound
	}
	writeJSON(w, status, map[string]string{"error": err.Error()})
}
