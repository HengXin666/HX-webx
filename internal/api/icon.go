package api

import (
	"io"
	"net/http"
	"strings"
	"time"
)

const iconMax = 512 << 10

var iconClient = &http.Client{Timeout: 2 * time.Second}

// icon answers a service's declared icon, or its /favicon.ico; an absolute icon URL is a redirect. Manifest and <link> discovery is not ported
func (s *Server) icon(w http.ResponseWriter, r *http.Request) {
	svc, err := s.service(r.Context(), r.PathValue("name"))
	if err != nil {
		s.writeErr(w, err)
		return
	}
	src := svc.Icon
	if strings.HasPrefix(src, "http://") || strings.HasPrefix(src, "https://") {
		w.Header().Set("X-HX-Webx-Icon-Source", src)
		http.Redirect(w, r, src, http.StatusFound)
		return
	}
	if src == "" {
		src = "/favicon.ico"
	}
	if !strings.HasPrefix(src, "/") {
		src = "/" + src
	}
	url := s.health.base(svc) + src
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, url, nil)
	if err == nil {
		var res *http.Response
		if res, err = iconClient.Do(req); err == nil {
			defer res.Body.Close()
			ct := res.Header.Get("Content-Type")
			if res.StatusCode == http.StatusOK && (strings.HasPrefix(ct, "image/") || strings.HasSuffix(src, ".ico")) {
				w.Header().Set("Content-Type", ct)
				w.Header().Set("Cache-Control", "private, max-age=600")
				w.Header().Set("X-HX-Webx-Icon-Source", url)
				_, _ = io.Copy(w, io.LimitReader(res.Body, iconMax))
				return
			}
		}
	}
	s.writeErr(w, fail(http.StatusNotFound, "没有图标: %s", svc.Name))
}
