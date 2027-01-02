package api

import (
	"context"
	"os"
	"runtime/debug"
	"strings"
)

func uidGid() (int, int) { return os.Getuid(), os.Getgid() }

// buildCommit is HX_WEBX_GIT_SHA, else the VCS revision the binary was built from, else nil
func buildCommit() any {
	if c := strings.TrimSpace(os.Getenv("HX_WEBX_GIT_SHA")); c != "" {
		return c
	}
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, s := range bi.Settings {
			if s.Key == "vcs.revision" {
				return s.Value
			}
		}
	}
	return nil
}

// Sweep removes services whose TTL ran out, as the Node sweep did; their groups lose them as members, processes are left alone
func (s *Server) Sweep(ctx context.Context) {
	svcs, err := s.st.Services(ctx)
	if err != nil {
		return
	}
	now := s.now()
	var gone []string
	s.mu.Lock()
	for _, sv := range svcs {
		if sv.TTL > 0 && now.After(sv.UpdatedAt.Add(sv.TTL)) {
			if ok, _, err := s.st.DeleteService(ctx, sv.Name); err == nil && ok {
				gone = append(gone, string(sv.Name))
				s.health.forget(sv.Name)
			}
		}
	}
	if len(gone) > 0 {
		_ = s.Reload(ctx)
	}
	s.mu.Unlock()
	if len(gone) > 0 {
		s.Log.Info("expired services removed", "services", strings.Join(gone, ","))
	}
}
