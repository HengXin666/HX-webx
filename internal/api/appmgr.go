package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/appmgr"
	"github.com/HengXin666/HX-webx/internal/store"
)

// managedWire is what GET /api/apps adds to each app the manager knows: the installed build and the newest release seen
type managedWire struct {
	Source    string `json:"source,omitempty"`
	Version   string `json:"version,omitempty"`
	Latest    string `json:"latest,omitempty"`
	Previous  string `json:"previous,omitempty"`
	Updatable bool   `json:"updatable"`
}

// appMgrRoutes are the app manager behind the daemon's store lock, so the panel and agents do what `hx-webxd app` does
// while the daemon runs; see .agents/notes/implemented/architecture/2027-01-02-console-served-by-daemon.md
func (s *Server) appMgrRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/apps/scan", s.handle(func(r *http.Request) (any, error) {
		return s.withManager(r.Context(), func(ctx context.Context, m *appmgr.Manager) (any, error) { return m.Scan(ctx) })
	}))
	mux.HandleFunc("POST /api/apps/register", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		key, _ := body["key"].(string)
		if key == "" {
			return nil, fail(http.StatusBadRequest, "key 必填: 扫描报告里候选项的 key")
		}
		o := appmgr.AddOptions{}
		if raw, _ := body["id"].(string); raw != "" {
			if o.ID, err = app.ParseID(raw); err != nil {
				return nil, fail(http.StatusBadRequest, "%s", err.Error())
			}
		}
		o.Repo, _ = body["repo"].(string)
		o.Asset, _ = body["asset"].(string)
		o.Sums, _ = body["sums"].(string)
		return s.withManager(r.Context(), func(ctx context.Context, m *appmgr.Manager) (any, error) {
			v, notes, err := m.RegisterCandidate(ctx, key, o)
			if err != nil {
				return nil, badRequest(err)
			}
			return map[string]any{"app": v, "notes": nonNil(notes)}, s.Reload(ctx)
		})
	}))
	mux.HandleFunc("POST /api/apps/trash", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		raw, _ := body["paths"].([]any)
		paths := make([]string, 0, len(raw))
		for _, p := range raw {
			if ps, ok := p.(string); ok {
				paths = append(paths, ps)
			}
		}
		return s.withManager(r.Context(), func(ctx context.Context, m *appmgr.Manager) (any, error) {
			moved, err := m.Trash(ctx, paths)
			if err != nil {
				return nil, badRequest(err)
			}
			return map[string]any{"trashed": nonNil(moved)}, nil
		})
	}))
	mux.HandleFunc("POST /api/apps/{id}/check", s.handle(func(r *http.Request) (any, error) {
		return s.managed(r, func(ctx context.Context, m *appmgr.Manager, id app.ID, _ map[string]any) (any, error) {
			return m.Check(ctx, id)
		})
	}))
	for _, verb := range []string{"update", "rollback"} {
		mux.HandleFunc("POST /api/apps/{id}/"+verb, s.handle(func(r *http.Request) (any, error) {
			return s.managed(r, func(ctx context.Context, m *appmgr.Manager, id app.ID, body map[string]any) (any, error) {
				force, _ := body["force"].(bool)
				restart, _ := body["restart"].(bool)
				o := appmgr.UpdateOptions{Force: force, Restart: restart}
				if verb == "update" {
					return m.Update(ctx, id, o)
				}
				return m.Rollback(ctx, id, o)
			})
		}))
	}
}

// withManager runs fn with the manager, one call at a time: the manager is not safe for concurrent callers
func (s *Server) withManager(ctx context.Context, fn func(context.Context, *appmgr.Manager) (any, error)) (any, error) {
	if s.AppMgr == nil {
		return nil, fail(http.StatusServiceUnavailable, "应用管理不可用: %s", orText(s.AppMgrReason, "守护进程没有配置它"))
	}
	s.mgrMu.Lock()
	defer s.mgrMu.Unlock()
	out, err := fn(context.WithoutCancel(ctx), s.AppMgr)
	return out, managerErr(err)
}

func (s *Server) managed(r *http.Request, fn func(context.Context, *appmgr.Manager, app.ID, map[string]any) (any, error)) (any, error) {
	id, err := app.ParseID(r.PathValue("id"))
	if err != nil {
		return nil, fail(http.StatusBadRequest, "%s", err.Error())
	}
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	return s.withManager(r.Context(), func(ctx context.Context, m *appmgr.Manager) (any, error) { return fn(ctx, m, id, body) })
}

// managerErr maps the manager's sentinel errors to statuses; GitHub's rate limit is the caller's to wait out
func managerErr(err error) error {
	var rl appmgr.RateLimitError
	switch {
	case err == nil:
		return nil
	case errors.Is(err, appmgr.ErrNoUpdate):
		return fail(http.StatusConflict, "%s", err.Error())
	case errors.As(err, &rl):
		return fail(http.StatusTooManyRequests, "%s", err.Error())
	}
	return err
}

// badRequest blames the request for a refused register or trash; a read-only store stays a 503
func badRequest(err error) error {
	if errors.Is(err, store.ErrReadOnly) {
		return err
	}
	return fail(http.StatusBadRequest, "%s", err.Error())
}

// managedByID is the manager's view of every registered app, empty when the manager is not configured
func (s *Server) managedByID(ctx context.Context) map[app.ID]managedWire {
	out := map[app.ID]managedWire{}
	if s.AppMgr == nil {
		return out
	}
	all, err := s.AppMgr.List(ctx)
	if err != nil {
		s.Log.Warn("app manager list", "err", err)
		return out
	}
	for _, v := range all {
		// An app declared before the manager (Node import, POST /api/apps) has no manager row and nothing to update
		if v.Source == "" && v.Manifest == nil {
			continue
		}
		w := managedWire{Source: v.Source, Version: v.Version, Latest: v.Latest, Previous: v.Previous}
		w.Updatable = v.Manifest != nil && v.Manifest.Update != nil
		out[v.ID] = w
	}
	return out
}
