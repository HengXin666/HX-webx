package api

import (
	"net/http"
)

// DaemonInfo is the daemon's own lifecycle as the API sees it
type DaemonInfo struct {
	Version  string
	SafeMode bool
	// Quit marks the daemon quit and ends it with exit 0, so systemd neither restarts nor re-activates it
	Quit func(by string) error
}

func (s *Server) daemonRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/daemon", s.handle(func(r *http.Request) (any, error) {
		if s.Daemon == nil {
			return map[string]any{"managed": false}, nil
		}
		return map[string]any{"managed": true, "version": s.Daemon.Version, "safeMode": s.Daemon.SafeMode}, nil
	}))
	mux.HandleFunc("POST /api/daemon/quit", s.handle(func(r *http.Request) (any, error) {
		if s.Daemon == nil || s.Daemon.Quit == nil {
			return nil, fail(http.StatusNotImplemented, "这个守护进程不支持退出")
		}
		by := s.authenticate(r)
		if by == "" {
			by = "anonymous"
		}
		if err := s.Daemon.Quit("api:" + by); err != nil {
			return nil, err
		}
		return map[string]any{"quitting": true, "restart": "hx-webxd start"}, nil
	}))
}
