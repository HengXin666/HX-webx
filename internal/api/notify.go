package api

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/HengXin666/HX-webx/internal/alert"
	"github.com/HengXin666/HX-webx/internal/store"
)

const centerMax = 200

func (s *Server) notifyView() map[string]any {
	c := s.Hub.Config()
	ok, why := s.Hub.DesktopAvailable()
	desktop := map[string]any{"available": ok}
	if why != "" {
		desktop["reason"] = why
	}
	return map[string]any{"channels": alert.MaskedChannels(c), "rules": nonNil(c.Rules), "quietHours": c.Quiet, "quietNow": s.Hub.QuietNow(), "desktop": desktop}
}

func nonNil[T any](v []T) []T {
	if v == nil {
		return []T{}
	}
	return v
}

func (s *Server) unread(ctx context.Context) (int, error) {
	return s.st.CountEvents(ctx, store.EventQuery{Notifiable: true, Since: s.Hub.Config().LastReadAt})
}

func (s *Server) center(ctx context.Context, limit int) (any, error) {
	if limit <= 0 {
		limit = 50
	}
	evs, err := s.st.QueryEvents(ctx, store.EventQuery{Notifiable: true, Limit: min(limit, centerMax)})
	if err != nil {
		return nil, err
	}
	unread, err := s.unread(ctx)
	if err != nil {
		return nil, err
	}
	items := make([]opsEvent, 0, len(evs))
	for _, e := range evs {
		items = append(items, opsOf(e))
	}
	return map[string]any{"lastReadAt": s.Hub.Config().LastReadAt.UnixMilli(), "unread": unread, "items": items}, nil
}

func (s *Server) notifyRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/notify/config", s.handle(func(*http.Request) (any, error) { return s.notifyView(), nil }))
	mux.HandleFunc("PUT /api/notify/config", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		next, err := alert.ApplyUpdate(s.Hub.Config(), body)
		if err != nil {
			return nil, fail(http.StatusBadRequest, "%s", err.Error())
		}
		if err := s.Hub.Replace(r.Context(), next); err != nil {
			return nil, err
		}
		return s.notifyView(), nil
	}))
	mux.HandleFunc("POST /api/notify/channels/{id}/test", func(w http.ResponseWriter, r *http.Request) {
		res, ok := s.Hub.Test(r.Context(), r.PathValue("id"))
		if !ok {
			s.writeErr(w, fail(http.StatusNotFound, "通知渠道不存在: %s", r.PathValue("id")))
			return
		}
		if !res.OK {
			writeAPI(w, http.StatusBadGateway, map[string]any{"ok": false, "data": res, "error": orText(res.Reason, "发送失败")})
			return
		}
		writeAPI(w, http.StatusOK, map[string]any{"ok": true, "data": res})
	})
	mux.HandleFunc("GET /api/notify/center", s.handle(func(r *http.Request) (any, error) {
		n, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		return s.center(r.Context(), n)
	}))
	mux.HandleFunc("POST /api/notify/center/read", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		until := s.now()
		if v, has := body["until"]; has {
			n, ok := number(v)
			if !ok || n <= 0 {
				return nil, fail(http.StatusBadRequest, "until 必须是 epoch 毫秒")
			}
			until = time.UnixMilli(int64(n))
		}
		if err := s.Hub.MarkRead(r.Context(), until); err != nil {
			return nil, err
		}
		return s.center(r.Context(), 50)
	}))
}

func orText(s, def string) string {
	if s == "" {
		return def
	}
	return s
}
