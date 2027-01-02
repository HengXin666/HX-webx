package api

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
)

var nameRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

func normalizeName(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func (s *Server) serviceRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/services", s.handle(func(r *http.Request) (any, error) {
		w, err := s.read(r.Context(), true)
		if err != nil {
			return nil, err
		}
		out := make([]serviceView, 0, len(w.services))
		for _, sv := range w.services {
			out = append(out, s.viewOf(w, sv, true))
		}
		return out, nil
	}))
	mux.HandleFunc("GET /api/services/{name}", s.handle(func(r *http.Request) (any, error) {
		return s.viewNamed(r.Context(), r.PathValue("name"))
	}))
	mux.HandleFunc("POST /api/services", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		name, _ := body["name"].(string)
		return s.register(r.Context(), normalizeName(name), body, false)
	}))
	mux.HandleFunc("PUT /api/services/{name}", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		delete(body, "name")
		return s.register(r.Context(), r.PathValue("name"), body, true)
	}))
	mux.HandleFunc("DELETE /api/services/{name}", s.handle(s.unregister))
	mux.HandleFunc("POST /api/services/{name}/pin", s.handle(s.pin))
	s.controlRoutes(mux)
}

func (s *Server) viewNamed(ctx context.Context, name string) (serviceView, error) {
	svc, err := s.service(ctx, name)
	if err != nil {
		return serviceView{}, err
	}
	w, err := s.read(ctx, false)
	if err != nil {
		return serviceView{}, err
	}
	s.health.check(ctx, svc, isStopped(w, svc.Name))
	return s.viewOf(w, svc, true), nil
}

// register is POST (create or replace) and PUT (replace an existing one, 404 otherwise); both share one builder
func (s *Server) register(ctx context.Context, name string, body map[string]any, mustExist bool) (any, error) {
	s.mu.Lock()
	var prev *service.Service
	if sv, err := s.service(ctx, name); err == nil {
		prev, name = &sv, string(sv.Name)
	} else if mustExist {
		s.mu.Unlock()
		return nil, err
	}
	var stored any
	if prev != nil {
		b, _ := json.Marshal(wireOf(*prev))
		_ = json.Unmarshal(b, &stored)
	}
	restored, err := restoreRedacted(body, stored, "", "")
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	svc, err := buildService(name, restored.(map[string]any), prev, s.now())
	if err == nil {
		err = s.st.Apply(ctx, store.Batch{Services: []service.Service{svc}})
	}
	if err == nil {
		err = s.Reload(ctx)
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.health.forget(svc.Name)
	return s.viewNamed(ctx, string(svc.Name))
}

// buildService turns a register or edit body into a declaration with the Node rules: most fields absent means default,
// while source, pinned, egressGroup and the deploy fields absent mean keep, and null clears a deploy field
func buildService(name string, b map[string]any, prev *service.Service, now time.Time) (service.Service, error) {
	if name == "" || !nameRE.MatchString(name) {
		return service.Service{}, fail(http.StatusBadRequest, "注册名不合法：仅支持字母/数字/中划线/点，长度 1-64")
	}
	port, ok := number(b["port"])
	if !ok || port != math.Trunc(port) || port < 1 || port > 65535 {
		return service.Service{}, fail(http.StatusBadRequest, "端口必须是 1-65535 的整数")
	}
	str := func(k string) string { v, _ := b[k].(string); return strings.TrimSpace(v) }
	entry := map[string]any{"name": name, "port": int(port), "host": "127.0.0.1", "protocol": "http"}
	if h, ok := b["host"].(string); ok {
		entry["host"] = strings.TrimSpace(h)
	}
	if b["protocol"] == "https" {
		entry["protocol"] = "https"
	}
	path := ""
	if p := str("path"); p != "" && p != "/" {
		path = "/" + strings.Trim(p, "/")
	}
	entry["path"] = path
	hp := str("healthPath")
	switch {
	case hp != "" && !strings.HasPrefix(hp, "/"):
		hp = "/" + hp
	case hp == "" && path != "" && path != "/api":
		hp = path + "/health"
	case hp == "":
		hp = "/"
	}
	entry["healthPath"] = hp
	for _, k := range []string{"description", "startCommand", "icon"} {
		entry[k] = str(k)
	}
	if wd := str("workdir"); wd != "" {
		entry["workdir"] = expandHome(wd)
	}
	if ttl, ok := number(b["ttlMs"]); ok && ttl > 0 {
		entry["ttlMs"] = int64(ttl)
	}
	entry["source"] = "ai"
	switch b["source"] {
	case "manual", "cli", "ai":
		entry["source"] = b["source"]
	default:
		if prev != nil {
			entry["source"] = string(prev.Source)
		}
	}
	if v, ok := b["egressGroup"]; !ok {
		if prev != nil {
			entry["egressGroup"] = prev.EgressGroup
		}
	} else if g, ok := v.(string); ok {
		g = strings.TrimSpace(g)
		if r := []rune(g); len(r) > 64 {
			g = string(r[:64])
		}
		entry["egressGroup"] = g
	}
	if p, ok := b["pinned"].(bool); ok {
		entry["pinned"] = p
	} else if prev != nil {
		entry["pinned"] = prev.Pinned
	}
	if err := deployFields(entry, b, prev); err != nil {
		return service.Service{}, err
	}
	entry["createdAt"], entry["updatedAt"] = now.UnixMilli(), now.UnixMilli()
	if prev != nil {
		entry["createdAt"] = prev.CreatedAt.UnixMilli()
	}
	raw, _ := json.Marshal(entry)
	o, err := rawjson.ParseObject(raw)
	if err != nil {
		return service.Service{}, err
	}
	svc, _, err := service.Parse(o)
	if err != nil {
		return service.Service{}, fail(http.StatusBadRequest, "%s", err.Error())
	}
	if prev != nil {
		svc.Extra = prev.Extra
	}
	return svc, nil
}

// deployFields validation is service.Parse's, shared with import
func deployFields(entry, b map[string]any, prev *service.Service) error {
	keep := func(k string, fromPrev func() any) {
		v, ok := b[k]
		switch {
		case !ok && prev != nil:
			if pv := fromPrev(); pv != nil {
				entry[k] = pv
			}
		case ok && v != nil:
			entry[k] = v
		}
	}
	keep("env", func() any {
		if len(prev.Deploy.Env) == 0 {
			return nil
		}
		return prev.Deploy.Env
	})
	keep("preStart", func() any { return prev.Deploy.PreStart })
	keep("stopTimeoutMs", func() any { return msOrNil(prev.Deploy.StopTimeout) })
	keep("readyTimeoutMs", func() any { return msOrNil(prev.Deploy.ReadyTimeout) })
	return nil
}

func msOrNil(d *time.Duration) any {
	if d == nil {
		return nil
	}
	return d.Milliseconds()
}

func number(v any) (float64, bool) {
	switch n := v.(type) {
	case float64:
		return n, true
	case string:
		var f float64
		if err := json.Unmarshal([]byte(strings.TrimSpace(n)), &f); err == nil {
			return f, true
		}
	}
	return 0, false
}

func expandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			p = home + p[1:]
		}
	}
	if abs, err := filepath.Abs(p); err == nil {
		return abs
	}
	return p
}

func (s *Server) unregister(r *http.Request) (any, error) {
	ctx := r.Context()
	s.mu.Lock()
	svc, err := s.service(ctx, r.PathValue("name"))
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	w, err := s.read(ctx, false)
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	st := w.statuses[string(svc.Name)]
	orphan := st != nil && st.MainPID > 0
	_, groups, err := s.st.DeleteService(ctx, svc.Name)
	if err == nil {
		err = s.Reload(ctx)
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	s.health.forget(svc.Name)
	s.broker.invalidate(string(svc.Name))
	if groups == nil {
		groups = []string{}
	}
	out := map[string]any{"removed": true, "orphanRunning": orphan, "removedFromGroups": groups}
	if orphan {
		out["hint"] = "注册项已移除，但进程仍在运行; unit " + st.Unit + " 还在, 重新注册同名服务即可继续「停止」"
	}
	return out, nil
}

func (s *Server) pin(r *http.Request) (any, error) {
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	pinned, ok := body["pinned"].(bool)
	if !ok {
		return nil, fail(http.StatusBadRequest, "pinned 必须是布尔值")
	}
	ctx := r.Context()
	s.mu.Lock()
	svc, err := s.service(ctx, r.PathValue("name"))
	if err == nil {
		svc.Pinned = pinned
		err = s.st.Apply(ctx, store.Batch{Services: []service.Service{svc}})
	}
	if err == nil {
		err = s.Reload(ctx)
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	return s.viewNamed(ctx, string(svc.Name))
}
