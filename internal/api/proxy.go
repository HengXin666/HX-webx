package api

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"

	"github.com/HengXin666/HX-webx/internal/secret"
)

// proxy forwards /proxy/<name>/<rest> to the service with <name> stripped, injecting its stored credential;
// the daemon's own session cookie and tokens never go downstream
func (s *Server) proxy(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	svc, err := s.service(r.Context(), name)
	if err != nil {
		writeRaw(w, http.StatusNotFound, map[string]any{"ok": false, "error": "未知服务: " + name})
		return
	}
	if s.health.get(svc.Name).base == "" {
		s.health.check(r.Context(), svc, false)
	}
	target, err := url.Parse(s.health.base(svc))
	if err != nil {
		writeRaw(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "代理目标地址无效: " + string(svc.Name)})
		return
	}
	creds, err := s.st.Credentials(r.Context())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	cred := creds[svc.Name]
	inject := map[string]string{}
	if cred != nil {
		inject = injectHeaders(cred)
		if fl, ok := cred.(secret.FormLogin); ok {
			if c := s.broker.ticket(r.Context(), string(svc.Name), fl, target.String()); c != "" {
				inject["Cookie"] = c
			}
		}
	}
	var only *secret.Header
	if h, ok := cred.(secret.Header); ok && h.SessionOnly {
		only = &h
	}
	human := s.passwordSession(r)
	rest := strings.TrimPrefix(r.URL.Path, "/proxy/"+name)
	if rest == "" {
		rest = "/"
	}
	rp := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.URL.Path, pr.Out.URL.RawPath = rest, ""
			pr.Out.Host = target.Host
			s.forwardHeaders(pr.In, pr.Out.Header, inject, only, human)
			pr.Out.Header.Set("X-HX-Webx-Proxied-For", string(svc.Name))
		},
		ModifyResponse: func(res *http.Response) error {
			if _, form := cred.(secret.FormLogin); form && (res.StatusCode == 401 || res.StatusCode == 403) {
				s.broker.invalidate(string(svc.Name))
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			s.health.forget(svc.Name)
			writeRaw(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "代理目标不可达: " + string(svc.Name) + " (" + errText(err) + ")"})
		},
	}
	rp.ServeHTTP(w, r)
}

func errText(err error) string {
	msg := err.Error()
	if i := strings.LastIndex(msg, ": "); i >= 0 {
		return msg[i+2:]
	}
	return msg
}

// forwardHeaders is the one writer of Cookie and Authorization on the way out: drop our session cookie, keep the rest,
// add the ticket; keep a foreign Authorization unless a credential replaces it, never forward our own tokens
func (s *Server) forwardHeaders(in *http.Request, out http.Header, inject map[string]string, only *secret.Header, human bool) {
	var kept []string
	for _, c := range in.Cookies() {
		if c.Name != SessionCookie {
			kept = append(kept, c.Name+"="+c.Value)
		}
	}
	if t := inject["Cookie"]; t != "" {
		kept = append(kept, t)
	}
	out.Del("Cookie")
	if len(kept) > 0 {
		out.Set("Cookie", strings.Join(kept, "; "))
	}
	if a := inject["Authorization"]; a != "" {
		out.Set("Authorization", a)
	} else if tok := bearer(in); tok != "" && s.auth.ownToken(tok) {
		out.Del("Authorization")
	}
	for k, v := range inject {
		if k != "Cookie" && k != "Authorization" {
			out.Set(k, v)
		}
	}
	if only != nil {
		out.Del(only.Name)
		if human {
			out.Set(only.Name, only.Value)
		}
	}
}
