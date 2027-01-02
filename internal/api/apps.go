package api

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/rawjson"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
)

func appWire(a app.App) map[string]any {
	runner, _ := app.MarshalRunner(a.Runner)
	m := map[string]any{"id": a.ID, "title": a.Title, "kind": a.Kind, "runner": json.RawMessage(runner), "pinned": a.Pinned,
		"autostart": a.Autostart, "createdAt": a.CreatedAt.UnixMilli(), "updatedAt": a.UpdatedAt.UnixMilli()}
	for k, v := range map[string]string{"desktopId": a.DesktopID, "icon": a.Icon, "url": a.URL} {
		if v != "" {
			m[k] = v
		}
	}
	if a.HealthURL != "" {
		m["health"] = map[string]string{"url": a.HealthURL}
	}
	return m
}

func (s *Server) appRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/apps", s.handle(func(r *http.Request) (any, error) {
		views, err := s.appViews(r.Context())
		return map[string]any{"apps": views, "units": s.Apps != nil, "unitsReason": s.UnitsReason, "manager": s.AppMgr != nil,
			"managerReason": s.AppMgrReason}, err
	}))
	mux.HandleFunc("GET /api/apps/{id}", s.handle(func(r *http.Request) (any, error) {
		views, err := s.appViews(r.Context())
		if err != nil {
			return nil, err
		}
		for _, v := range views {
			if v["id"] == app.ID(r.PathValue("id")) {
				return v, nil
			}
		}
		return nil, fail(http.StatusNotFound, "没有这个 APP: %s", r.PathValue("id"))
	}))
	mux.HandleFunc("POST /api/apps", s.handle(func(r *http.Request) (any, error) { return s.putApp(r, "") }))
	mux.HandleFunc("PUT /api/apps/{id}", s.handle(func(r *http.Request) (any, error) { return s.putApp(r, r.PathValue("id")) }))
	mux.HandleFunc("DELETE /api/apps/{id}", s.handle(s.deleteApp))
	for _, verb := range []string{"start", "stop", "restart"} {
		mux.HandleFunc("POST /api/apps/{id}/"+verb, s.handle(func(r *http.Request) (any, error) { return s.appAction(r, verb) }))
	}
	mux.HandleFunc("GET /api/apps/{id}/logs", s.handle(func(r *http.Request) (any, error) {
		lines, _ := strconv.Atoi(r.URL.Query().Get("lines"))
		if lines <= 0 {
			lines = 200
		}
		a, err := s.app(r.Context(), r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		unit := supervise.AppEntry(a).Unit
		if s.Units == nil {
			return map[string]any{"id": a.ID, "unit": unit, "lines": []string{}}, nil
		}
		out, err := s.Units.Journal(r.Context(), unit, min(lines, 5000))
		if err != nil {
			return nil, err
		}
		for i := range out {
			out[i] = RedactMessage(out[i])
		}
		return map[string]any{"id": a.ID, "unit": unit, "lines": out}, nil
	}))
}

func (s *Server) app(ctx context.Context, id string) (app.App, error) {
	apps, err := s.st.Apps(ctx)
	if err != nil {
		return app.App{}, err
	}
	for _, a := range apps {
		if string(a.ID) == id {
			return a, nil
		}
	}
	return app.App{}, fail(http.StatusNotFound, "没有这个 APP: %s", id)
}

func (s *Server) appViews(ctx context.Context) ([]map[string]any, error) {
	apps, err := s.st.Apps(ctx)
	if err != nil {
		return nil, err
	}
	statuses := map[string]supervise.Status{}
	if s.Apps != nil {
		sts, err := s.Apps.Statuses(ctx)
		if err != nil {
			return nil, err
		}
		for _, st := range sts {
			statuses[st.Key] = st
		}
	}
	managed := s.managedByID(ctx)
	out := make([]map[string]any, 0, len(apps))
	for _, a := range apps {
		v := appWire(a)
		if m, ok := managed[a.ID]; ok {
			v["managed"] = m
		}
		if st, ok := statuses[string(a.ID)]; ok {
			v["status"] = st
			v["running"] = st.Active == "active" || st.Active == "activating" || st.Active == "reloading"
		}
		out = append(out, v)
	}
	return out, nil
}

func (s *Server) putApp(r *http.Request, id string) (any, error) {
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	ctx := r.Context()
	s.mu.Lock()
	defer s.mu.Unlock()
	var stored any
	prev, perr := s.app(ctx, id)
	if id == "" {
		rawID, _ := body["id"].(string)
		if old, err := s.app(ctx, rawID); err == nil {
			return nil, fail(http.StatusConflict, "APP %s 已存在, 用 PUT 修改", old.ID)
		}
	} else {
		if perr != nil {
			return nil, perr
		}
		body["id"] = id
		stored = appWire(prev)
		b, _ := json.Marshal(stored)
		_ = json.Unmarshal(b, &stored)
	}
	restored, err := restoreRedacted(body, stored, "", "")
	if err != nil {
		return nil, err
	}
	obj := restored.(map[string]any)
	now := s.now().UnixMilli()
	obj["createdAt"], obj["updatedAt"] = now, now
	if id != "" {
		obj["createdAt"] = prev.CreatedAt.UnixMilli()
	}
	raw, _ := json.Marshal(obj)
	o, err := rawjson.ParseObject(raw)
	if err != nil {
		return nil, err
	}
	a, err := app.Parse(o)
	if err != nil {
		return nil, fail(http.StatusBadRequest, "%s", err.Error())
	}
	if err := s.st.Apply(ctx, store.Batch{Apps: []app.App{a}}); err != nil {
		return nil, err
	}
	if err := s.Reload(ctx); err != nil {
		return nil, err
	}
	return appWire(a), nil
}

// deleteApp refuses while the app runs: removing the declaration must never orphan a live unit silently
func (s *Server) deleteApp(r *http.Request) (any, error) {
	ctx := r.Context()
	s.mu.Lock()
	defer s.mu.Unlock()
	a, err := s.app(ctx, r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if s.Apps != nil {
		sts, err := s.Apps.Statuses(ctx)
		if err != nil {
			return nil, err
		}
		for _, st := range sts {
			if st.Key == string(a.ID) && st.MainPID > 0 {
				return nil, fail(http.StatusConflict, "%s 还在运行, 先停止再删除", a.Title)
			}
		}
	}
	if err := s.st.UnregisterApp(ctx, a.ID); err != nil {
		return nil, err
	}
	return map[string]any{"id": a.ID}, s.Reload(ctx)
}

func (s *Server) appAction(r *http.Request, verb string) (any, error) {
	if s.Apps == nil {
		return nil, fail(http.StatusServiceUnavailable, "systemd --user 不可用: %s", s.UnitsReason)
	}
	ctx := context.WithoutCancel(r.Context())
	id := strings.TrimSpace(r.PathValue("id"))
	if _, err := s.app(ctx, id); err != nil {
		return nil, err
	}
	switch verb {
	case "start":
		return s.Apps.Start(ctx, id)
	case "restart":
		return s.Apps.Restart(ctx, id)
	}
	return map[string]any{"id": id, "stopped": true}, s.Apps.Stop(ctx, id)
}
