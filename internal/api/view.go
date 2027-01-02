package api

import (
	"context"
	"strconv"
	"time"

	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
)

// serviceWire is a declaration in the Node registry shape
type serviceWire struct {
	Name           string            `json:"name"`
	Host           string            `json:"host"`
	Port           int               `json:"port"`
	Protocol       string            `json:"protocol"`
	Path           string            `json:"path,omitempty"`
	HealthPath     string            `json:"healthPath"`
	Description    string            `json:"description,omitempty"`
	Workdir        string            `json:"workdir,omitempty"`
	StartCommand   string            `json:"startCommand,omitempty"`
	Icon           string            `json:"icon,omitempty"`
	EgressGroup    string            `json:"egressGroup,omitempty"`
	Pinned         bool              `json:"pinned"`
	Source         string            `json:"source"`
	TTLMs          int64             `json:"ttlMs"`
	Env            map[string]string `json:"env,omitempty"`
	PreStart       string            `json:"preStart,omitempty"`
	StopTimeoutMs  *int64            `json:"stopTimeoutMs,omitempty"`
	ReadyTimeoutMs *int64            `json:"readyTimeoutMs,omitempty"`
	CreatedAt      int64             `json:"createdAt"`
	UpdatedAt      int64             `json:"updatedAt"`
}

func durMs(d *time.Duration) *int64 {
	if d == nil {
		return nil
	}
	v := d.Milliseconds()
	return &v
}

func wireOf(s service.Service) serviceWire {
	hp := s.HealthPath
	if hp == "" {
		hp = "/"
	}
	return serviceWire{
		Name: string(s.Name), Host: s.Host, Port: int(s.Port), Protocol: string(s.Protocol), Path: s.Path, HealthPath: hp,
		Description: s.Description, Workdir: s.Workdir, StartCommand: s.StartCommand, Icon: s.Icon, EgressGroup: s.EgressGroup,
		Pinned: s.Pinned, Source: string(s.Source), TTLMs: s.TTL.Milliseconds(), Env: s.Deploy.Env, PreStart: s.Deploy.PreStart,
		StopTimeoutMs: durMs(s.Deploy.StopTimeout), ReadyTimeoutMs: durMs(s.Deploy.ReadyTimeout),
		CreatedAt: s.CreatedAt.UnixMilli(), UpdatedAt: s.UpdatedAt.UnixMilli(),
	}
}

// respawnView is the breaker in the Node watchdog's shape
type respawnView struct {
	Enabled          bool   `json:"enabled"`
	AutoRestarts     int    `json:"autoRestarts"`
	NextDelayMs      int    `json:"nextDelayMs"`
	CircuitOpenUntil *int64 `json:"circuitOpenUntil,omitempty"`
	CircuitOpenCount int    `json:"circuitOpenCount"`
	CrashTimes       []int  `json:"crashTimes"`
	DisabledAt       *int64 `json:"disabledAt,omitempty"`
	Note             string `json:"note,omitempty"`
}

// runView is a service's run state, read from its unit on every request
type runView struct {
	Managed            bool         `json:"managed"`
	State              string       `json:"state"`
	PID                *int         `json:"pid"`
	StartedAt          any          `json:"startedAt"`
	UptimeSec          *int64       `json:"uptimeSec,omitempty"`
	LogFile            *string      `json:"logFile"`
	Mode               *string      `json:"mode"`
	Command            *string      `json:"command"`
	Daemonized         bool         `json:"daemonized"`
	CanStart           bool         `json:"canStart"`
	CanStop            bool         `json:"canStop"`
	StartBlockedReason string       `json:"startBlockedReason,omitempty"`
	StopBlockedReason  string       `json:"stopBlockedReason,omitempty"`
	Note               string       `json:"note,omitempty"`
	RecentLog          *string      `json:"recentLog,omitempty"`
	Respawn            *respawnView `json:"respawn,omitempty"`
	Unit               string       `json:"unit,omitempty"`
	MemoryBytes        *uint64      `json:"memoryBytes,omitempty"`
	CPUNanos           *uint64      `json:"cpuNanos,omitempty"`
	Tasks              *uint64      `json:"tasks,omitempty"`
	Stale              bool         `json:"stale,omitempty"`
}

const unitMode = "systemd-unit"

func strp(s string) *string { return &s }

// runOf derives the run view from the unit status; st is nil for a service the daemon does not run
func (s *Server) runOf(svc service.Service, st *supervise.Status, online bool, withVolatile bool) runView {
	configured := svc.StartCommand != "" && svc.Workdir != ""
	v := runView{State: "unmanaged", LogFile: strp("journald:" + supervise.ServiceUnit(svc.Name))}
	if svc.StartCommand != "" {
		v.Command = strp(svc.StartCommand)
	}
	if st != nil {
		v.Unit, v.MemoryBytes, v.CPUNanos, v.Tasks, v.Stale = st.Unit, st.Memory, st.CPUNanos, st.Tasks, st.Stale
		v.LogFile = strp("journald:" + st.Unit)
		running := units.ActiveState(st.Active) != units.Inactive && units.ActiveState(st.Active) != units.Failed
		v.Managed = running || st.Intent != supervise.IntentNone
		if v.Managed {
			v.Mode = strp(unitMode)
			switch units.ActiveState(st.Active) {
			case units.Active:
				v.State = "running"
				if !online {
					v.State, v.Note = "degraded", "unit 在运行, 但健康检查未通过: 服务可能还在启动, 或端口不再响应"
				}
			case units.Activating, units.Reloading, units.Deactivating:
				v.State, v.Note = "degraded", "unit 状态 "+st.Active+"/"+st.Sub
			case units.Failed:
				v.State, v.Note = "failed", "unit 失败 ("+st.Sub+", 退出码 "+itoa(st.ExitCode)+")"
			default:
				v.State = "stopped"
			}
			if st.MainPID > 0 {
				pid := st.MainPID
				v.PID = &pid
			}
			if running {
				v.StartedAt = ms(st.Since)
				if withVolatile && !st.Since.IsZero() {
					up := int64(s.now().Sub(st.Since).Seconds())
					v.UptimeSec = &up
				}
			}
			v.Respawn = respawnOf(st)
		}
	}
	switch {
	case !s.KillEnabled:
		v.StartBlockedReason = "服务端已禁用启动（KILL_ENABLED=false）"
	case s.Services == nil:
		v.StartBlockedReason = "systemd --user 不可用, 守护进程不管理进程: " + s.UnitsReason
	case svc.StartCommand == "":
		v.StartBlockedReason = "未配置启动命令：编辑注册项补上 startCommand"
	case !configured:
		v.StartBlockedReason = "未配置项目路径：编辑注册项补上 workdir"
	case v.State == "running":
		v.StartBlockedReason = "已在运行（PID " + pidText(v.PID) + "）"
	}
	v.CanStart = v.StartBlockedReason == ""
	switch {
	case !v.Managed:
		v.StopBlockedReason = "不是面板启动的，无法从面板停止"
	case !s.KillEnabled:
		v.StopBlockedReason = "服务端已禁用停止（KILL_ENABLED=false）"
	case v.State == "stopped":
		v.StopBlockedReason = "已停止"
	}
	v.CanStop = v.StopBlockedReason == ""
	if withVolatile {
		v.RecentLog = strp("")
	}
	return v
}

func pidText(p *int) string {
	if p == nil {
		return "未知"
	}
	return itoa(*p)
}

func respawnOf(st *supervise.Status) *respawnView {
	b := st.Breaker
	r := &respawnView{
		Enabled: st.Intent != supervise.IntentStopped && b.Phase != supervise.Disabled, AutoRestarts: st.NRestarts,
		CircuitOpenCount: b.Trips, CrashTimes: []int{},
	}
	for _, c := range b.Crashes {
		r.CrashTimes = append(r.CrashTimes, int(c.UnixMilli()))
	}
	switch b.Phase {
	case supervise.Cooling:
		u := b.Until.UnixMilli()
		r.CircuitOpenUntil, r.Note = &u, "熔断冷却中"
	case supervise.Disabled:
		u := b.Until.UnixMilli()
		if b.Until.IsZero() {
			u = time.Now().UnixMilli()
		}
		r.DisabledAt, r.Note = &u, "连续熔断, 已停用; 手动启动后恢复"
	}
	if st.Intent == supervise.IntentStopped {
		r.Note = "用户已停止, 不会自动拉起"
	}
	return r
}

// serviceView is the Node ServiceView: declaration, health, derived groups and run state
type serviceView struct {
	serviceWire
	Online        bool     `json:"online"`
	LastCheckedAt any      `json:"lastCheckedAt,omitempty"`
	FailCount     int      `json:"failCount"`
	Groups        []string `json:"groups"`
	Run           runView  `json:"run"`
}

// world is one read of everything a view needs, taken once per request
type world struct {
	services []service.Service
	statuses map[string]*supervise.Status
	groupsOf map[string][]string
	groups   []groupRow
}

type groupRow struct {
	name    string
	title   string
	desc    string
	order   int
	members []string
	source  string
	created time.Time
	updated time.Time
}

func (s *Server) read(ctx context.Context, probe bool) (world, error) {
	w := world{statuses: map[string]*supervise.Status{}, groupsOf: map[string][]string{}}
	var err error
	if w.services, err = s.st.Services(ctx); err != nil {
		return w, err
	}
	gs, err := s.st.Groups(ctx)
	if err != nil {
		return w, err
	}
	for _, g := range gs {
		row := groupRow{name: string(g.Name), title: g.Title, desc: g.Description, order: g.Order, source: string(g.Source), created: g.CreatedAt, updated: g.UpdatedAt, members: []string{}}
		for _, m := range g.Members {
			row.members = append(row.members, string(m))
			w.groupsOf[string(m)] = append(w.groupsOf[string(m)], row.name)
		}
		w.groups = append(w.groups, row)
	}
	if s.Services != nil {
		sts, err := s.Services.Statuses(ctx)
		if err != nil {
			return w, err
		}
		for i := range sts {
			w.statuses[sts[i].Key] = &sts[i]
		}
	}
	if probe {
		s.health.checkMany(ctx, w.services, func(n service.Name) bool {
			st := w.statuses[string(n)]
			return st != nil && st.Intent == supervise.IntentStopped
		})
	}
	return w, nil
}

func (s *Server) viewOf(w world, svc service.Service, volatile bool) serviceView {
	p := s.health.get(svc.Name)
	groups := w.groupsOf[string(svc.Name)]
	if groups == nil {
		groups = []string{}
	}
	v := serviceView{serviceWire: wireOf(svc), Online: p.online, FailCount: p.failCount, Groups: groups,
		Run: s.runOf(svc, w.statuses[string(svc.Name)], p.online, volatile)}
	if volatile {
		v.LastCheckedAt = ms(p.checkedAt)
		if v.LastCheckedAt == nil {
			v.LastCheckedAt = jsonNull{}
		}
	}
	return v
}

// jsonNull renders as null where omitempty would otherwise drop the field
type jsonNull struct{}

func (jsonNull) MarshalJSON() ([]byte, error) { return []byte("null"), nil }

func itoa(n int) string { return strconv.Itoa(n) }
