package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/units"
)

const (
	pullTimeout     = 2 * time.Minute
	preStartTimeout = 10 * time.Minute
)

var commitRE = regexp.MustCompile(`^[0-9a-f]{7,40}$`)

type deployStep struct {
	Step       string `json:"step"`
	OK         bool   `json:"ok"`
	DurationMs int64  `json:"durationMs"`
	Message    string `json:"message"`
}

// redeploy builds before it stops: pull and preStart run as one-shot units while the old instance serves, so a failed build
// leaves it serving; only then is the service's unit replaced, without running preStart again
func (s *Server) redeploy(w http.ResponseWriter, r *http.Request) {
	ctx := context.WithoutCancel(r.Context())
	body, err := readBody(r)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	svc, err := s.service(ctx, r.PathValue("name"))
	if err != nil {
		s.writeErr(w, err)
		return
	}
	pull, isBool := body["pull"].(bool)
	if _, has := body["pull"]; has && !isBool {
		s.writeErr(w, fail(http.StatusBadRequest, "pull 必须是布尔值"))
		return
	}
	if err := s.runnable(svc); err != nil {
		s.writeErr(w, err)
		return
	}
	if _, busy := s.deploys.LoadOrStore(svc.Name, true); busy {
		s.writeErr(w, fail(http.StatusConflict, "服务 %s 正在重新部署", svc.Name))
		return
	}
	defer s.deploys.Delete(svc.Name)
	res := s.runDeploy(ctx, svc, pull)
	out := map[string]any{"ok": res["ok"], "data": res}
	status := http.StatusOK
	if res["ok"] != true {
		status = http.StatusBadGateway
		steps := res["steps"].([]deployStep)
		last := steps[len(steps)-1]
		out["error"] = fmt.Sprintf("重新部署失败于 %s: %s", last.Step, last.Message)
	}
	writeAPI(w, status, out)
}

func (s *Server) deployEvent(ctx context.Context, svc service.Service, level notify.Level, typ, msg string, detail map[string]any) {
	d, _ := json.Marshal(detail)
	s.Bus.Record(ctx, event.Event{At: s.now(), Level: level, Type: typ, Service: string(svc.Name), Message: msg, Detail: d})
}

func (s *Server) runDeploy(ctx context.Context, svc service.Service, pull bool) map[string]any {
	t0 := s.now()
	steps := []deployStep{}
	var commit any
	online := false
	s.deployEvent(ctx, svc, notify.Info, "deploy.started", fmt.Sprintf("%s 开始重新部署%s", svc.Name, map[bool]string{true: "（含 git pull）"}[pull]), map[string]any{"pull": pull})
	record := func(st deployStep) bool {
		steps = append(steps, st)
		level := notify.Info
		if !st.OK {
			level = notify.Error
		}
		s.deployEvent(ctx, svc, level, "deploy.step", fmt.Sprintf("%s 部署步骤 %s: %s", svc.Name, st.Step, st.Message),
			map[string]any{"step": st.Step, "ok": st.OK, "durationMs": st.DurationMs})
		return st.OK
	}
	job := func(step, command string, timeout time.Duration) bool {
		env := map[string]string{"PORT": strconv.Itoa(int(svc.Port))}
		for k, v := range svc.Deploy.Env {
			env[k] = v
		}
		env["HX_WEBX_SERVICE"] = string(svc.Name)
		start := s.now()
		jctx, cancel := context.WithTimeout(ctx, timeout+10*time.Second)
		res, err := s.Units.Run(jctx, units.Job{Unit: "hx-deploy-" + string(svc.Name) + ".service", Slice: units.SliceServices,
			Exec: []string{"/bin/bash", "-lc", command}, Workdir: svc.Workdir, Env: env, Timeout: timeout})
		cancel()
		st := deployStep{Step: step, OK: err == nil && res.Code == 0, DurationMs: s.now().Sub(start).Milliseconds(), Message: "完成"}
		lines := strings.Split(strings.TrimSpace(res.Output), "\n")
		if step == "pull" && st.OK {
			if last := strings.TrimSpace(lines[len(lines)-1]); commitRE.MatchString(last) {
				commit, st.Message = last, "已更新到 "+last
			}
		}
		if !st.OK {
			why := fmt.Sprintf("退出码 %d", res.Code)
			if err != nil {
				why = err.Error()
			}
			tail := strings.Join(lines[max(0, len(lines)-5):], "\n")
			st.Message = "失败（" + why + "）"
			if strings.TrimSpace(tail) != "" {
				st.Message += "\n" + RedactMessage(tail)
			}
		}
		return record(st)
	}
	ok := (!pull || job("pull", "git pull --ff-only && git rev-parse --short HEAD", pullTimeout)) &&
		(svc.Deploy.PreStart == "" || job("preStart", svc.Deploy.PreStart, preStartTimeout))
	if ok {
		w, err := s.read(ctx, false)
		msg := "无需停止（未在面板托管下运行）"
		if err == nil {
			if st := w.statuses[string(svc.Name)]; st != nil && st.MainPID > 0 {
				msg = fmt.Sprintf("旧实例 %s (PID %d) 在新 unit 启动前停止", st.Unit, st.MainPID)
			}
		}
		record(deployStep{Step: "stop", OK: true, Message: msg})
		start := s.now()
		res, err := s.Services.Relaunch(ctx, string(svc.Name))
		st := deployStep{Step: "start", OK: err == nil, DurationMs: s.now().Sub(start).Milliseconds()}
		switch {
		case err != nil:
			st.Message = strings.SplitN(err.Error(), "\n", 2)[0]
		case res.Ready:
			online = true
			st.Message = fmt.Sprintf("已启动 (PID %d, %dms 就绪)", res.MainPID, st.DurationMs)
		default:
			st.Message = fmt.Sprintf("已启动 (PID %d), 端口未就绪", res.MainPID)
		}
		ok = record(st)
	}
	dur := s.now().Sub(t0)
	last := steps[len(steps)-1]
	if ok {
		s.deployEvent(ctx, svc, notify.Info, "deploy.finished", fmt.Sprintf("%s 重新部署完成, 用时 %ds", svc.Name, int(dur.Seconds())),
			map[string]any{"ok": true, "durationMs": dur.Milliseconds(), "commit": commit, "online": online})
	} else {
		msg := fmt.Sprintf("%s 重新部署失败于 %s: %s", svc.Name, last.Step, strings.SplitN(last.Message, "\n", 2)[0])
		s.deployEvent(ctx, svc, notify.Info, "deploy.finished", msg, map[string]any{"ok": false, "durationMs": dur.Milliseconds(), "online": online})
		s.deployEvent(ctx, svc, notify.Error, "deploy.failed", msg, map[string]any{"step": last.Step})
	}
	return map[string]any{"name": svc.Name, "ok": ok, "steps": steps, "commit": commit, "online": online}
}
