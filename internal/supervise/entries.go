package supervise

import (
	"context"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/units"
)

const (
	serviceRestartDelay = 2 * time.Second
	defaultReadyTimeout = 8 * time.Second
	defaultStopTimeout  = 5 * time.Second
	appStopTimeout      = 15 * time.Second
	preStartTimeout     = 10 * time.Minute
)

// backoff is systemd's side of crash handling. Unpinned: systemd alone gives up after 6 starts in 2 minutes, later than the
// daemon's breaker, so it only decides while the daemon is away. Pinned: systemd never gives up and backs off to 5 minutes
func backoff(policy units.RestartPolicy, delay time.Duration, pinned bool) units.Backoff {
	if pinned {
		return units.Backoff{Policy: policy, Delay: delay, Steps: 6, MaxDelay: 5 * time.Minute}
	}
	return units.Backoff{Policy: policy, Delay: delay, Steps: 3, MaxDelay: 30 * time.Second, LimitInterval: 2 * time.Minute, LimitBurst: 6}
}

// ServiceUnit is the unit a web service runs in
func ServiceUnit(n service.Name) string { return "hx-svc-" + string(n) + ".service" }

// AppUnit is the unit a transient app runs in; the Node launcher used the same name
func AppUnit(id app.ID) string { return "hx-app-" + string(id) + ".service" }

// ServiceEntry maps a service declaration; a service without a start command and workdir is only registered, not run
func ServiceEntry(s service.Service) (Entry, bool) {
	if strings.TrimSpace(s.StartCommand) == "" || strings.TrimSpace(s.Workdir) == "" {
		return Entry{}, false
	}
	unit := ServiceUnit(s.Name)
	env := map[string]string{"PORT": strconv.Itoa(int(s.Port))}
	for k, v := range s.Deploy.Env {
		env[k] = v
	}
	env["HX_WEBX_SERVICE"] = string(s.Name)
	t := &units.Transient{
		Unit:            unit,
		Slice:           units.SliceServices,
		Description:     "HX-webx service " + string(s.Name),
		Exec:            []string{"/bin/bash", "-lc", "cd " + shellQuote(s.Workdir) + " && exec /bin/bash -c " + shellQuote(s.StartCommand)},
		Workdir:         s.Workdir,
		Env:             env,
		Backoff:         backoff(units.RestartOnFailure, serviceRestartDelay, s.Pinned),
		TimeoutStop:     defaultStopTimeout,
		RemainAfterExit: true,
	}
	if s.Deploy.PreStart != "" {
		t.PreExec = []string{"/bin/bash", "-lc", "cd " + shellQuote(s.Workdir) + " && " + s.Deploy.PreStart}
		t.TimeoutStart = preStartTimeout
	}
	if s.Deploy.StopTimeout != nil && *s.Deploy.StopTimeout > 0 {
		t.TimeoutStop = *s.Deploy.StopTimeout
	}
	ready := defaultReadyTimeout
	if s.Deploy.ReadyTimeout != nil {
		ready = *s.Deploy.ReadyTimeout
	}
	host, port := s.Host, int(s.Port)
	return Entry{
		Key:          string(s.Name),
		Unit:         unit,
		Legacy:       []string{"hx-app-svc-" + string(s.Name) + ".service"},
		Transient:    t,
		Pinned:       s.Pinned,
		Ready:        func(ctx context.Context) bool { return PortOpen(ctx, host, port) },
		ReadyTimeout: ready,
	}, true
}

// AppEntry maps an app declaration: a transient runner gets its own unit, a unit runner is driven as installed
func AppEntry(a app.App) Entry {
	e := Entry{Key: string(a.ID), Pinned: a.Pinned}
	switch r := a.Runner.(type) {
	case app.Unit:
		e.Unit = r.Unit
	case app.Transient:
		e.Unit = AppUnit(a.ID)
		e.Transient = &units.Transient{
			Unit:        e.Unit,
			Slice:       units.SliceApps,
			Description: "HX-webx app " + a.Title,
			Exec:        r.Exec,
			Workdir:     r.Workdir,
			Env:         r.Env,
			Backoff:     backoff(units.RestartPolicy(r.Restart), time.Duration(r.RestartSec)*time.Second, a.Pinned),
			TimeoutStop: appStopTimeout,
		}
	}
	return e
}

// PortOpen dials the port; a loopback host is tried on both 127.0.0.1 and ::1, since a dev server often binds only one
func PortOpen(ctx context.Context, host string, port int) bool {
	hosts := []string{host}
	switch host {
	case "", "localhost", "127.0.0.1", "::1", "0.0.0.0", "::":
		hosts = []string{"127.0.0.1", "::1"}
	}
	d := net.Dialer{Timeout: 300 * time.Millisecond}
	for _, h := range hosts {
		c, err := d.DialContext(ctx, "tcp", net.JoinHostPort(h, strconv.Itoa(port)))
		if err == nil {
			_ = c.Close()
			return true
		}
	}
	return false
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
