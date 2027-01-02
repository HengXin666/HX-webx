package api

import (
	"context"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
)

var dayRE = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func (s *Server) opsRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/info", s.handle(func(r *http.Request) (any, error) {
		c, err := s.st.Counts(r.Context())
		if err != nil {
			return nil, err
		}
		info := s.serverInfo(c.Services, c.Groups)
		info["uptimeSec"] = int64(s.now().Sub(s.startedAt).Seconds())
		info["dataDir"], info["proxyPrefix"], info["apiPrefix"] = s.DataDir, "/proxy", "/api"
		info["hostUid"], info["hostGid"] = uidGid()
		info["listen"] = nonNil(s.Listen)
		info["cgroupTrapped"] = []string{}
		info["build"] = map[string]any{"commit": buildCommit()}
		if s.Services == nil {
			info["execReason"] = s.UnitsReason
		}
		return info, nil
	}))
	mux.HandleFunc("GET /api/ops/events", s.handle(s.events))
	mux.HandleFunc("GET /api/ops/watchdog", s.handle(func(r *http.Request) (any, error) {
		w, err := s.read(r.Context(), false)
		if err != nil {
			return nil, err
		}
		out := s.watchdogSummary(w)
		ok, why := s.Hub.DesktopAvailable()
		out["notify"] = map[string]any{"available": ok, "reason": why}
		items := []supervise.Status{}
		for _, st := range w.statuses {
			items = append(items, *st)
		}
		if s.Apps != nil {
			if apps, err := s.Apps.Statuses(r.Context()); err == nil {
				items = append(items, apps...)
			}
		}
		out["items"] = items
		return out, nil
	}))
	mux.HandleFunc("POST /api/ops/watchdog/tick", s.handle(func(r *http.Request) (any, error) {
		if s.Services == nil {
			return nil, fail(http.StatusServiceUnavailable, "systemd --user 不可用: %s", s.UnitsReason)
		}
		ctx := context.WithoutCancel(r.Context())
		for _, sup := range []*supervise.Supervisor{s.Services, s.Apps} {
			if err := sup.Tick(ctx); err != nil {
				return nil, err
			}
		}
		w, err := s.read(ctx, false)
		if err != nil {
			return nil, err
		}
		return map[string]any{"acted": []string{}, "stats": s.watchdogSummary(w)}, nil
	}))
	mux.HandleFunc("POST /api/ops/notify/test", func(w http.ResponseWriter, r *http.Request) {
		res, _ := s.Hub.Test(r.Context(), "desktop")
		if !res.OK {
			s.writeErr(w, fail(http.StatusServiceUnavailable, "%s", orText(res.Reason, "通知通道不可用")))
			return
		}
		writeAPI(w, http.StatusOK, map[string]any{"ok": true, "data": res})
	})
}

// watchdogSummary counts breakers; the numbers are the supervisors', systemd restarts crashes
func (s *Server) watchdogSummary(w world) map[string]any {
	watched, open, disabled, restarts := 0, 0, 0, 0
	for _, st := range w.statuses {
		if st.Intent == supervise.IntentRun {
			watched++
		}
		restarts += st.NRestarts
		switch st.Breaker.Phase {
		case supervise.Cooling:
			open++
		case supervise.Disabled:
			disabled++
		}
	}
	return map[string]any{"enabled": s.Services != nil, "intervalMs": 2000, "watched": watched, "circuitOpen": open, "disabled": disabled, "autoRestarts": restarts}
}

func (s *Server) events(r *http.Request) (any, error) {
	q := r.URL.Query()
	level := q.Get("level")
	if level != "" && level != "info" && level != "warn" && level != "error" {
		return nil, fail(http.StatusBadRequest, "level 必须是 info / warn / error")
	}
	limit, err := strconv.Atoi(q.Get("limit"))
	if err != nil || limit <= 0 {
		limit = 200
	}
	eq := store.EventQuery{Limit: min(limit, 5000), Level: level, Service: q.Get("service")}
	if since, err := strconv.ParseInt(q.Get("since"), 10, 64); err == nil && since > 0 {
		eq.Since = time.UnixMilli(since)
	}
	if day := q.Get("day"); day != "" {
		if !dayRE.MatchString(day) {
			return nil, fail(http.StatusBadRequest, "day 必须是 YYYY-MM-DD")
		}
		start, err := time.ParseInLocation("2006-01-02", day, time.Local)
		if err != nil {
			return nil, fail(http.StatusBadRequest, "day 必须是 YYYY-MM-DD")
		}
		eq.Since, eq.Until = start.Add(-time.Millisecond), start.AddDate(0, 0, 1)
	}
	evs, err := s.st.QueryEvents(r.Context(), eq)
	if err != nil {
		return nil, err
	}
	out := make([]opsEvent, 0, len(evs))
	for _, e := range evs {
		out = append(out, opsOf(e))
	}
	days, size, err := s.st.EventDays(r.Context())
	if err != nil {
		return nil, err
	}
	total, err := s.st.CountEvents(r.Context(), store.EventQuery{})
	if err != nil {
		return nil, err
	}
	return map[string]any{"events": out, "days": nonNil(days), "buffered": total, "bytes": size}, nil
}
