package api

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/notify"
)

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || host == "" {
		return "local"
	}
	return host
}

func (s *Server) authEvent(r *http.Request, level notify.Level, typ, msg string, detail map[string]any) {
	d, _ := json.Marshal(detail)
	s.Bus.Record(r.Context(), event.Event{At: s.now(), Level: level, Type: typ, Message: msg, Detail: d})
}

func (s *Server) authRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/auth/status", func(w http.ResponseWriter, r *http.Request) {
		local := peerOf(r).local
		ok := local || s.auth.VerifySession(cookie(r, SessionCookie), s.now())
		var user any
		if ok {
			user = s.auth.Username()
		}
		writeRaw(w, http.StatusOK, map[string]any{"ok": true, "data": map[string]any{
			"authenticated": ok, "username": user, "sessionTtlMs": sessionTTL.Milliseconds(), "local": local}})
	})
	mux.HandleFunc("POST /api/auth/login", func(w http.ResponseWriter, r *http.Request) {
		ip := clientIP(r)
		if wait := s.auth.throttle(ip, s.now()); wait > 0 {
			sec := int(wait.Seconds() + 0.999)
			w.Header().Set("Retry-After", strconv.Itoa(sec))
			writeRaw(w, http.StatusTooManyRequests, map[string]any{"ok": false, "error": fmt.Sprintf("尝试过于频繁, 请 %ds 后重试", sec)})
			return
		}
		body, err := readBody(r)
		user, _ := body["username"].(string)
		pass, _ := body["password"].(string)
		if err != nil || user == "" || pass == "" {
			writeRaw(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "缺少用户名或口令"})
			return
		}
		if !s.auth.VerifyPassword(user, pass) {
			s.auth.noteFailure(ip, s.now())
			s.authEvent(r, notify.Warn, "auth.login_failed", fmt.Sprintf("登录失败: %s (来自 %s)", user, ip), map[string]any{"ip": ip, "username": user})
			writeRaw(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "用户名或口令不正确"})
			return
		}
		s.auth.noteSuccess(ip)
		http.SetCookie(w, &http.Cookie{Name: SessionCookie, Value: s.auth.IssueSession(s.now()), Path: "/", HttpOnly: true,
			SameSite: http.SameSiteLaxMode, MaxAge: int(sessionTTL.Seconds())})
		s.authEvent(r, notify.Info, "auth.login", fmt.Sprintf("登录成功: %s (来自 %s)", user, ip), map[string]any{"ip": ip, "username": user})
		writeRaw(w, http.StatusOK, map[string]any{"ok": true, "data": map[string]any{"authenticated": true, "username": s.auth.Username(), "sessionTtlMs": sessionTTL.Milliseconds()}})
	})
	mux.HandleFunc("POST /api/auth/logout", func(w http.ResponseWriter, _ *http.Request) {
		http.SetCookie(w, &http.Cookie{Name: SessionCookie, Value: "", Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: -1})
		writeRaw(w, http.StatusOK, map[string]any{"ok": true, "data": map[string]any{"authenticated": false}})
	})
}
