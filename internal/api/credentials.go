package api

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"sort"
	"strings"

	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
)

// maskSecret keeps the first three and last two characters, so a panel can show a secret is set without showing it
func maskSecret(v string) string {
	r := []rune(v)
	if len(r) <= 6 {
		return strings.Repeat("•", len(r))
	}
	return string(r[:3]) + strings.Repeat("•", min(12, len(r)-5)) + string(r[len(r)-2:])
}

type credentialRow struct {
	Service string `json:"service"`
	Type    string `json:"type"`
	Hint    string `json:"hint"`
	Note    string `json:"note,omitempty"`
}

func hintOf(name string, c secret.Credential) credentialRow {
	row := credentialRow{Service: name, Type: c.Type()}
	switch v := c.(type) {
	case secret.Bearer:
		row.Hint, row.Note = maskSecret(v.Token), v.Note
	case secret.Basic:
		row.Hint, row.Note = v.Username+":"+maskSecret(v.Password), v.Note
	case secret.Header:
		row.Hint, row.Note = v.Name+": "+maskSecret(v.Value), v.Note
		if v.SessionOnly {
			row.Hint += " (仅登录会话)"
		}
	case secret.FormLogin:
		row.Hint, row.Note = v.LoginPath+" · "+v.Username+":"+maskSecret(v.Password), v.Note
	}
	return row
}

// credentialRoutes never answer a secret: reads give a masked hint, there is no read-back endpoint
func (s *Server) credentialRoutes(mux *http.ServeMux) {
	list := func(r *http.Request) ([]credentialRow, error) {
		creds, err := s.st.Credentials(r.Context())
		if err != nil {
			return nil, err
		}
		out := []credentialRow{}
		for name, c := range creds {
			out = append(out, hintOf(string(name), c))
		}
		sort.Slice(out, func(i, j int) bool { return out[i].Service < out[j].Service })
		return out, nil
	}
	mux.HandleFunc("GET /api/credentials", s.handle(func(r *http.Request) (any, error) { return list(r) }))
	mux.HandleFunc("GET /api/credentials/coverage", s.handle(func(r *http.Request) (any, error) {
		rows, err := list(r)
		if err != nil {
			return nil, err
		}
		by := map[string]credentialRow{}
		for _, c := range rows {
			by[c.Service] = c
		}
		svcs, err := s.st.Services(r.Context())
		if err != nil {
			return nil, err
		}
		items, configured := []map[string]any{}, 0
		for _, sv := range svcs {
			c, ok := by[string(sv.Name)]
			item := map[string]any{"name": sv.Name, "hasPanel": true, "configured": ok, "type": nil, "hint": nil, "note": nil}
			if ok {
				configured++
				item["type"], item["hint"] = c.Type, c.Hint
				if c.Note != "" {
					item["note"] = c.Note
				}
			}
			items = append(items, item)
		}
		return map[string]any{"items": items, "total": len(items), "configuredCount": configured, "tickets": s.broker.stats(s.now())}, nil
	}))
	mux.HandleFunc("PUT /api/credentials/{service}", s.handle(func(r *http.Request) (any, error) {
		body, err := readBody(r)
		if err != nil {
			return nil, err
		}
		if _, ok := body["type"]; !ok {
			return nil, fail(http.StatusBadRequest, "缺少 type")
		}
		raw, _ := json.Marshal(body)
		c, err := secret.ParseCredential(raw)
		if err != nil {
			return nil, fail(http.StatusBadRequest, "%s", err.Error())
		}
		name := r.PathValue("service")
		if err := s.st.Apply(r.Context(), store.Batch{Credentials: map[service.Name]secret.Credential{service.Name(name): c}}); err != nil {
			return nil, err
		}
		s.broker.invalidate(name)
		return map[string]any{"service": name, "saved": true}, nil
	}))
	mux.HandleFunc("DELETE /api/credentials/{service}", s.handle(func(r *http.Request) (any, error) {
		name := r.PathValue("service")
		removed, err := s.st.DeleteCredential(r.Context(), name)
		if err != nil {
			return nil, err
		}
		s.broker.invalidate(name)
		return map[string]any{"service": name, "removed": removed}, nil
	}))
}

// injectHeaders are the headers a credential adds to every proxied request; sessionOnly headers and form login are handled per request
func injectHeaders(c secret.Credential) map[string]string {
	switch v := c.(type) {
	case secret.Bearer:
		return map[string]string{"Authorization": "Bearer " + v.Token}
	case secret.Basic:
		return map[string]string{"Authorization": "Basic " + base64.StdEncoding.EncodeToString([]byte(v.Username+":"+v.Password))}
	case secret.Header:
		if !v.SessionOnly {
			return map[string]string{v.Name: v.Value}
		}
	}
	return map[string]string{}
}
