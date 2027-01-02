package api

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/HengXin666/HX-webx/internal/group"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
)

type memberView struct {
	Name         string       `json:"name"`
	Missing      bool         `json:"missing"`
	Online       bool         `json:"online"`
	RunState     string       `json:"runState"`
	CanStart     bool         `json:"canStart"`
	CanStop      bool         `json:"canStop"`
	Reason       string       `json:"reason,omitempty"`
	Port         int          `json:"port,omitempty"`
	URL          string       `json:"url,omitempty"`
	Workdir      string       `json:"workdir,omitempty"`
	StartCommand string       `json:"startCommand,omitempty"`
	Respawn      *respawnView `json:"respawn,omitempty"`
}

type groupView struct {
	Name         string       `json:"name"`
	Title        string       `json:"title,omitempty"`
	Description  string       `json:"description,omitempty"`
	Order        int          `json:"order"`
	Members      []string     `json:"members"`
	Source       string       `json:"source"`
	CreatedAt    int64        `json:"createdAt"`
	UpdatedAt    int64        `json:"updatedAt"`
	MembersView  []memberView `json:"membersView"`
	Total        int          `json:"total"`
	OnlineCount  int          `json:"onlineCount"`
	RunningCount int          `json:"runningCount"`
	Empty        bool         `json:"empty"`
	Healthy      bool         `json:"healthy"`
	CanStartAll  bool         `json:"canStartAll"`
	CanStopAll   bool         `json:"canStopAll"`
}

func (s *Server) groupRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/groups", s.handle(func(r *http.Request) (any, error) {
		w, err := s.read(r.Context(), true)
		if err != nil {
			return nil, err
		}
		out := make([]groupView, 0, len(w.groups))
		for _, g := range w.groups {
			out = append(out, s.groupViewOf(w, g))
		}
		return out, nil
	}))
	mux.HandleFunc("GET /api/groups/{name}", s.handle(func(r *http.Request) (any, error) {
		w, g, err := s.groupNamed(r.Context(), r.PathValue("name"), true)
		if err != nil {
			return nil, err
		}
		return s.groupViewOf(w, g), nil
	}))
	mux.HandleFunc("POST /api/groups", s.handle(s.putGroup))
	mux.HandleFunc("DELETE /api/groups/{name}", s.handle(func(r *http.Request) (any, error) {
		ok, err := s.st.DeleteGroup(r.Context(), service.Name(normalizeName(r.PathValue("name"))))
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, fail(http.StatusNotFound, "服务组不存在: %s", r.PathValue("name"))
		}
		return map[string]any{"removed": true, "hint": "组已删除；成员的进程未受影响（要停服务请用组「停止」或单个服务的停止/杀死）"}, nil
	}))
	mux.HandleFunc("POST /api/groups/{name}/start", s.handle(func(r *http.Request) (any, error) { return s.groupAction(r, true) }))
	mux.HandleFunc("POST /api/groups/{name}/stop", s.handle(func(r *http.Request) (any, error) { return s.groupAction(r, false) }))
}

func (s *Server) groupNamed(ctx context.Context, raw string, probe bool) (world, groupRow, error) {
	w, err := s.read(ctx, probe)
	if err != nil {
		return w, groupRow{}, err
	}
	for _, g := range w.groups {
		if g.name == normalizeName(raw) {
			return w, g, nil
		}
	}
	return w, groupRow{}, fail(http.StatusNotFound, "服务组不存在: %s", raw)
}

func (s *Server) groupViewOf(w world, g groupRow) groupView {
	v := groupView{Name: g.name, Title: g.title, Description: g.desc, Order: g.order, Members: g.members, Source: g.source,
		CreatedAt: g.created.UnixMilli(), UpdatedAt: g.updated.UnixMilli(), MembersView: []memberView{}}
	byName := map[string]service.Service{}
	for _, sv := range w.services {
		byName[string(sv.Name)] = sv
	}
	failed := false
	for _, m := range g.members {
		sv, ok := byName[m]
		if !ok {
			v.MembersView = append(v.MembersView, memberView{Name: m, Missing: true, RunState: "unknown", Reason: "服务不存在（组里留着已注销的名字）"})
			continue
		}
		run := s.runOf(sv, w.statuses[m], s.health.get(sv.Name).online, false)
		mv := memberView{Name: m, Online: s.health.get(sv.Name).online, RunState: run.State, CanStart: run.CanStart, CanStop: run.CanStop,
			Port: int(sv.Port), URL: fmt.Sprintf("%s://%s:%d%s", sv.Protocol, sv.Host, sv.Port, sv.Path), Workdir: sv.Workdir,
			StartCommand: sv.StartCommand, Respawn: run.Respawn}
		if !run.CanStart {
			mv.Reason = run.StartBlockedReason
		}
		v.Total++
		if mv.Online {
			v.OnlineCount++
		}
		if run.State == "running" {
			v.RunningCount++
		}
		failed = failed || run.State == "failed"
		v.CanStartAll = v.CanStartAll || run.CanStart
		v.CanStopAll = v.CanStopAll || run.CanStop
		v.MembersView = append(v.MembersView, mv)
	}
	v.Empty = v.Total == 0
	v.Healthy = v.RunningCount > 0 && !failed
	return v
}

func (s *Server) putGroup(r *http.Request) (any, error) {
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	rawName, _ := body["name"].(string)
	name := normalizeName(rawName)
	if !nameRE.MatchString(name) {
		return nil, fail(http.StatusBadRequest, "组名不合法：仅支持字母/数字/中划线/点，长度 1-64")
	}
	rawMembers, ok := body["members"].([]any)
	if !ok {
		return nil, fail(http.StatusBadRequest, "members 必须是服务注册名的数组（可以为空数组）")
	}
	ctx := r.Context()
	svcs, err := s.st.Services(ctx)
	if err != nil {
		return nil, err
	}
	known := map[string]bool{}
	for _, sv := range svcs {
		known[string(sv.Name)] = true
	}
	g := group.Group{Name: service.Name(name), Source: service.SourceManual, CreatedAt: s.now(), UpdatedAt: s.now()}
	var unknown []string
	seen := map[string]bool{}
	for _, m := range rawMembers {
		n := normalizeName(fmt.Sprint(m))
		if n == "" || seen[n] {
			continue
		}
		seen[n] = true
		if !known[n] {
			unknown = append(unknown, n)
			continue
		}
		g.Members = append(g.Members, service.Name(n))
	}
	if len(unknown) > 0 {
		return nil, fail(http.StatusBadRequest, "这些成员还没有注册，请先注册服务或用正确的注册名: %s", strings.Join(unknown, ", "))
	}
	g.Title, _ = body["title"].(string)
	g.Description, _ = body["description"].(string)
	if n, ok := number(body["order"]); ok {
		g.Order = int(n)
	}
	if src, _ := body["source"].(string); src == "ai" || src == "cli" {
		g.Source = service.Source(src)
	}
	s.mu.Lock()
	gs, err := s.st.Groups(ctx)
	if err == nil {
		for _, old := range gs {
			if old.Name == g.Name {
				g.CreatedAt, g.Extra = old.CreatedAt, old.Extra
			}
		}
		err = s.st.Apply(ctx, store.Batch{Groups: []group.Group{g}})
	}
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	w, row, err := s.groupNamed(ctx, name, false)
	if err != nil {
		return nil, err
	}
	return s.groupViewOf(w, row), nil
}

type groupItem struct {
	Name    string `json:"name"`
	OK      bool   `json:"ok"`
	Action  string `json:"action"`
	Message string `json:"message"`
	Online  *bool  `json:"online,omitempty"`
	ReadyMs *int64 `json:"readyMs,omitempty"`
}

// groupAction starts members in order, each waiting for ready, or stops them in reverse; a failure never stops the rest
func (s *Server) groupAction(r *http.Request, start bool) (any, error) {
	ctx := context.WithoutCancel(r.Context())
	w, g, err := s.groupNamed(ctx, r.PathValue("name"), false)
	if err != nil {
		return nil, err
	}
	byName := map[string]service.Service{}
	for _, sv := range w.services {
		byName[string(sv.Name)] = sv
	}
	order := append([]string(nil), g.members...)
	if !start {
		for i, j := 0, len(order)-1; i < j; i, j = i+1, j-1 {
			order[i], order[j] = order[j], order[i]
		}
	}
	items := []groupItem{}
	for _, m := range order {
		sv, ok := byName[m]
		if !ok {
			items = append(items, groupItem{Name: m, Action: "failed", Message: "服务不存在（组里留着已注销的名字）"})
			continue
		}
		if start {
			items = append(items, s.startMember(ctx, w, sv))
		} else {
			items = append(items, s.stopMember(ctx, w, sv))
		}
	}
	verb, done := "停止", "stopped"
	if start {
		verb, done = "启动", "started"
	}
	counts := map[string]int{}
	allOK := true
	for _, it := range items {
		counts[it.Action]++
		allOK = allOK && it.OK
	}
	summary := fmt.Sprintf("%s: %s %d 个", g.name, verb, counts[done])
	if counts["skipped"] > 0 {
		summary += fmt.Sprintf(", 跳过 %d 个", counts["skipped"])
	}
	if counts["failed"] > 0 {
		summary += fmt.Sprintf(", 失败 %d 个", counts["failed"])
	}
	return map[string]any{"name": g.name, "ok": allOK, "items": items, "summary": summary}, nil
}

func (s *Server) startMember(ctx context.Context, w world, sv service.Service) groupItem {
	name := string(sv.Name)
	st := w.statuses[name]
	if st != nil && st.Active == "active" {
		return groupItem{Name: name, OK: true, Action: "skipped", Message: "已在运行"}
	}
	if s.health.check(ctx, sv, false).online {
		return groupItem{Name: name, OK: true, Action: "skipped", Message: fmt.Sprintf("已在运行（端口 %d 上不是面板启动的进程）", sv.Port)}
	}
	if err := s.runnable(sv); err != nil {
		return groupItem{Name: name, Action: "failed", Message: err.Error()}
	}
	t0 := s.now()
	res, err := s.Services.Start(ctx, name)
	if err != nil {
		return groupItem{Name: name, Action: "failed", Message: strings.SplitN(err.Error(), "\n", 2)[0]}
	}
	online := res.Ready
	it := groupItem{Name: name, OK: true, Action: "started", Online: &online}
	if res.Ready {
		ready := s.now().Sub(t0).Milliseconds()
		it.ReadyMs, it.Message = &ready, fmt.Sprintf("已启动 (PID %d, %dms 就绪)", res.MainPID, ready)
	} else {
		it.Message = fmt.Sprintf("已启动 (PID %d)，但端口未在宽限期内就绪", res.MainPID)
	}
	return it
}

func (s *Server) stopMember(ctx context.Context, w world, sv service.Service) groupItem {
	name := string(sv.Name)
	st := w.statuses[name]
	switch {
	case st == nil || s.Services == nil:
		return groupItem{Name: name, OK: true, Action: "skipped", Message: "不是面板启动的，组停止不碰它（要按端口清理用「杀死」）"}
	case st.Active == "inactive" || st.Active == "failed":
		return groupItem{Name: name, OK: true, Action: "skipped", Message: "已经不在运行"}
	}
	if err := s.Services.Stop(ctx, name); err != nil {
		return groupItem{Name: name, Action: "failed", Message: strings.SplitN(err.Error(), "\n", 2)[0]}
	}
	return groupItem{Name: name, OK: true, Action: "stopped", Message: "已停止 " + st.Unit}
}
