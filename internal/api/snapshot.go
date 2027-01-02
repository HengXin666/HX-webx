package api

import (
	"context"
	"crypto/sha1"
	"encoding/base64"
	"net/http"
	"os"
	"strings"

	"github.com/HengXin666/HX-webx/internal/supervise"
)

// snapshotBody is the whole panel in one redacted body, without fields that move on every read (uptimeSec, lastCheckedAt,
// recentLog), so an unchanged system hashes to the same strong ETag
func (s *Server) snapshotBody(ctx context.Context) ([]byte, string, error) {
	w, err := s.read(ctx, true)
	if err != nil {
		return nil, "", err
	}
	services := make([]serviceView, 0, len(w.services))
	att := map[string]int{"failed": 0, "degraded": 0, "offline": 0, "circuitOpen": 0, "autoDisabled": 0, "total": 0}
	for _, sv := range w.services {
		v := s.viewOf(w, sv, false)
		services = append(services, v)
		st := w.statuses[string(sv.Name)]
		open := st != nil && st.Breaker.Phase == supervise.Cooling
		disabled := st != nil && st.Breaker.Phase == supervise.Disabled
		offline := !v.Online && v.Run.State == "unmanaged"
		for k, hit := range map[string]bool{"failed": v.Run.State == "failed", "degraded": v.Run.State == "degraded", "offline": offline, "circuitOpen": open, "autoDisabled": disabled} {
			if hit {
				att[k]++
			}
		}
		if v.Run.State == "failed" || v.Run.State == "degraded" || offline || open || disabled {
			att["total"]++
		}
	}
	groups := make([]map[string]any, 0, len(w.groups))
	for _, g := range w.groups {
		gv := s.groupViewOf(w, g)
		row := map[string]any{"name": gv.Name, "order": gv.Order, "members": gv.Members, "total": gv.Total, "onlineCount": gv.OnlineCount,
			"runningCount": gv.RunningCount, "healthy": gv.Healthy, "empty": gv.Empty}
		if gv.Title != "" {
			row["title"] = gv.Title
		}
		groups = append(groups, row)
	}
	unread, err := s.unread(ctx)
	if err != nil {
		return nil, "", err
	}
	data := map[string]any{
		"version":       1,
		"server":        s.serverInfo(len(services), len(groups)),
		"services":      services,
		"groups":        groups,
		"attention":     att,
		"watchdog":      s.watchdogSummary(w),
		"notifications": map[string]any{"unread": unread, "lastReadAt": s.Hub.Config().LastReadAt.UnixMilli(), "quietNow": s.Hub.QuietNow()},
	}
	body, err := RedactPayload(map[string]any{"ok": true, "data": data})
	if err != nil {
		return nil, "", err
	}
	sum := sha1.Sum(body)
	return body, `"` + base64.RawURLEncoding.EncodeToString(sum[:]) + `"`, nil
}

func (s *Server) serverInfo(services, groups int) map[string]any {
	mode, detail := unitMode, "每个服务和应用一个 systemd --user transient unit"
	if s.Services == nil {
		mode, detail = "unavailable", s.UnitsReason
	}
	return map[string]any{"name": "HX-Webx Registry", "version": Version, "pid": os.Getpid(), "startedAt": s.startedAt.UnixMilli(),
		"bootedAt": s.startedAt.UnixMilli(), "execMode": mode, "execDetail": detail, "killEnabled": s.KillEnabled,
		"launchEnabled": s.KillEnabled, "serviceCount": services, "groupCount": groups}
}

func etagMatches(header, etag string) bool {
	for _, t := range strings.Split(header, ",") {
		if t = strings.TrimSpace(t); t == etag || t == "*" {
			return true
		}
	}
	return false
}

func (s *Server) snapshot(w http.ResponseWriter, r *http.Request) {
	body, etag, err := s.snapshotBody(r.Context())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "no-cache")
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(body)
}
