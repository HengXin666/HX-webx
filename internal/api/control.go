package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"syscall"

	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
)

func isStopped(w world, n service.Name) bool {
	st := w.statuses[string(n)]
	return st != nil && st.Intent == supervise.IntentStopped
}

func (s *Server) controlRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/services/{name}/start", s.handle(s.start))
	mux.HandleFunc("POST /api/services/{name}/stop", s.handle(s.stop))
	mux.HandleFunc("POST /api/services/{name}/kill", s.handle(s.kill))
	mux.HandleFunc("GET /api/services/{name}/logs", s.handle(s.logs))
	mux.HandleFunc("POST /api/services/{name}/redeploy", s.redeploy)
	mux.HandleFunc("GET /api/ports/{port}", s.handle(s.port))
}

// runnable is a service the daemon can start: declared with a command and an existing workdir, units managed, kill enabled
func (s *Server) runnable(svc service.Service) error {
	switch {
	case !s.KillEnabled:
		return fail(http.StatusForbidden, "服务端已禁用启动（KILL_ENABLED=false）")
	case s.Services == nil:
		return fail(http.StatusServiceUnavailable, "systemd --user 不可用, 无法启动服务: %s", s.UnitsReason)
	case strings.TrimSpace(svc.StartCommand) == "":
		return fail(http.StatusBadRequest, "服务 %s 未配置 startCommand", svc.Name)
	case strings.TrimSpace(svc.Workdir) == "":
		return fail(http.StatusBadRequest, "服务 %s 未配置 workdir", svc.Name)
	}
	if fi, err := os.Stat(svc.Workdir); err != nil || !fi.IsDir() {
		return fail(http.StatusBadRequest, "workdir 不存在: %s", svc.Workdir)
	}
	return nil
}

func (s *Server) start(r *http.Request) (any, error) {
	ctx := context.WithoutCancel(r.Context())
	svc, err := s.service(ctx, r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	if err := s.runnable(svc); err != nil {
		return nil, err
	}
	w, err := s.read(ctx, false)
	if err != nil {
		return nil, err
	}
	if st := w.statuses[string(svc.Name)]; st != nil && units.ActiveState(st.Active) == units.Active {
		return nil, fail(http.StatusConflict, "服务 %s 已在运行（PID %d）", svc.Name, st.MainPID)
	}
	if pids := listeners(int(svc.Port)); len(pids) > 0 {
		return nil, fail(http.StatusConflict, "端口 %d 已被其它进程占用 (PID %s)", svc.Port, joinPIDs(pids))
	}
	t0 := s.now()
	res, err := s.Services.Start(ctx, string(svc.Name))
	logTail := s.journalTail(ctx, res.Unit, 30)
	if err != nil {
		if res.Unit == "" || strings.Contains(err.Error(), "systemd-run") {
			return nil, fail(http.StatusBadGateway, "启动失败: %v", err)
		}
		return nil, fail(http.StatusBadGateway, "启动失败: %v\n%s", err, logTail)
	}
	p := s.health.check(ctx, svc, false)
	out := map[string]any{
		"name": svc.Name, "pid": res.MainPID, "mode": unitMode, "logFile": "journald:" + res.Unit, "unit": res.Unit,
		"startedAt": t0.UnixMilli(), "online": p.online || res.Ready, "readyMs": nil, "logTail": logTail,
	}
	if res.Ready {
		out["readyMs"] = s.now().Sub(t0).Milliseconds()
	} else {
		out["warning"] = fmt.Sprintf("unit 已启动, 但端口 %d 没在宽限期内就绪 (慢启动, 或端口与注册不一致)", svc.Port)
	}
	return out, nil
}

func (s *Server) journalTail(ctx context.Context, unit string, n int) string {
	if s.Units == nil || unit == "" {
		return ""
	}
	lines, err := s.Units.Journal(ctx, unit, n)
	if err != nil {
		return ""
	}
	return strings.Join(lines, "\n")
}

func signalOf(body map[string]any) string {
	if body["signal"] == "SIGKILL" {
		return "SIGKILL"
	}
	return "SIGTERM"
}

// stop ends only what the daemon runs; a process started by hand is refused, as in Node
func (s *Server) stop(r *http.Request) (any, error) {
	ctx := context.WithoutCancel(r.Context())
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	svc, err := s.service(ctx, r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	if !s.KillEnabled {
		return nil, fail(http.StatusForbidden, "服务端已禁用停止（KILL_ENABLED=false）")
	}
	w, err := s.read(ctx, false)
	if err != nil {
		return nil, err
	}
	st := w.statuses[string(svc.Name)]
	if st == nil || s.Services == nil || (st.Intent == supervise.IntentNone && st.MainPID == 0) {
		return nil, fail(http.StatusConflict, "服务 %s 不是面板启动的, 不能从面板停止; 按端口清理用 /kill", svc.Name)
	}
	sig := signalOf(body)
	killed := []int{}
	if st.MainPID > 0 {
		killed = append(killed, st.MainPID)
	}
	if sig == "SIGKILL" {
		err = s.Services.Kill(ctx, string(svc.Name))
	} else {
		err = s.Services.Stop(ctx, string(svc.Name))
	}
	if err != nil {
		return nil, err
	}
	msg := "已停止 " + st.Unit
	if len(killed) == 0 {
		msg = "已经不在运行, 记为用户停止"
	}
	return map[string]any{"name": svc.Name, "signal": sig, "ok": true, "message": msg, "killedPids": killed}, nil
}

// kill ends whatever listens on the service's port, and its unit when the daemon runs it; the registration stays
func (s *Server) kill(r *http.Request) (any, error) {
	ctx := context.WithoutCancel(r.Context())
	if !s.KillEnabled {
		return nil, fail(http.StatusForbidden, "服务端已禁用 kill 功能（KILL_ENABLED=false）")
	}
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	svc, err := s.service(ctx, r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	sig := signalOf(body)
	w, err := s.read(ctx, false)
	if err != nil {
		return nil, err
	}
	results := []map[string]any{}
	released := false
	if st := w.statuses[string(svc.Name)]; st != nil && s.Services != nil && st.MainPID > 0 {
		if sig == "SIGKILL" {
			err = s.Services.Kill(ctx, string(svc.Name))
		} else {
			err = s.Services.Stop(ctx, string(svc.Name))
		}
		ok := err == nil
		msg := fmt.Sprintf("已发送 %s 至 unit %s (PID %d)", sig, st.Unit, st.MainPID)
		if err != nil {
			msg = err.Error()
		}
		results = append(results, map[string]any{"pid": st.MainPID, "command": svc.StartCommand, "signal": sig, "ok": ok, "message": msg})
		released = ok
	}
	for _, p := range processesOn(int(svc.Port)) {
		e := syscall.Kill(p.PID, map[string]syscall.Signal{"SIGKILL": syscall.SIGKILL, "SIGTERM": syscall.SIGTERM}[sig])
		msg := fmt.Sprintf("已发送 %s 至进程 %d", sig, p.PID)
		if e != nil && !errors.Is(e, syscall.ESRCH) {
			msg = e.Error()
		}
		results = append(results, map[string]any{"pid": p.PID, "command": p.Command, "signal": sig, "ok": e == nil || errors.Is(e, syscall.ESRCH), "message": msg})
	}
	if len(results) == 0 {
		return nil, fail(http.StatusNotFound, "未找到占用端口 %d 的进程", svc.Port)
	}
	return map[string]any{"ok": true, "name": svc.Name, "signal": sig, "results": results, "released": released, "unregistered": false}, nil
}

func (s *Server) logs(r *http.Request) (any, error) {
	svc, err := s.service(r.Context(), r.PathValue("name"))
	if err != nil {
		return nil, err
	}
	tail, err := strconv.Atoi(r.URL.Query().Get("tail"))
	if err != nil || tail <= 0 {
		tail = 200
	}
	tail = min(tail, 5000)
	unit := supervise.ServiceUnit(svc.Name)
	if s.Services != nil {
		if sts, err := s.Services.Statuses(r.Context()); err == nil {
			for _, st := range sts {
				if st.Key == string(svc.Name) {
					unit = st.Unit
				}
			}
		}
	}
	out := map[string]any{"name": svc.Name, "logFile": "journald:" + unit, "exists": false, "size": 0, "truncated": false, "content": ""}
	if s.Units == nil {
		return out, nil
	}
	lines, err := s.Units.Journal(r.Context(), unit, tail)
	if err != nil {
		return nil, err
	}
	content := strings.Join(lines, "\n")
	out["exists"], out["size"], out["truncated"], out["content"] = len(lines) > 0, len(content), len(lines) >= tail, RedactMessage(content)
	return out, nil
}

func (s *Server) port(r *http.Request) (any, error) {
	port, err := strconv.Atoi(r.PathValue("port"))
	if err != nil || port < 1 || port > 65535 {
		return nil, fail(http.StatusBadRequest, "端口必须是 1-65535 的整数")
	}
	w, err := s.read(r.Context(), false)
	if err != nil {
		return nil, err
	}
	var on []service.Service
	for _, sv := range w.services {
		if int(sv.Port) == port {
			on = append(on, sv)
		}
	}
	s.health.checkMany(r.Context(), on, nil)
	views := make([]serviceView, 0, len(on))
	for _, sv := range on {
		views = append(views, s.viewOf(w, sv, true))
	}
	procs := processesOn(port)
	return map[string]any{"port": port, "used": len(views) > 0 || len(procs) > 0, "services": views, "processes": procs}, nil
}

func joinPIDs(pids []int) string {
	out := make([]string, len(pids))
	for i, p := range pids {
		out[i] = strconv.Itoa(p)
	}
	return strings.Join(out, ", ")
}
