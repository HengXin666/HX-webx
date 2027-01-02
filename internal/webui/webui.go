// Package webui serves the built console (web/dist) with SPA fallback, cache headers and precompressed variants;
// see .agents/notes/implemented/architecture/2027-01-02-console-served-by-daemon.md
package webui

import (
	"fmt"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"
)

const (
	// Vite puts content-hashed files under assets/, so a changed file always has a new name
	immutable    = "public, max-age=31536000, immutable"
	revalidate   = "no-cache"
	indexHTML    = "index.html"
	assetsPrefix = "/assets/"
)

// Handler serves files under one directory; it holds the directory open, so a rename of dist during a deploy is seen
// only after a restart
type Handler struct {
	root *os.Root
}

// New opens dir and checks it holds index.html
func New(dir string) (*Handler, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("web root: %w", err)
	}
	st, err := root.Stat(indexHTML)
	if err != nil || !st.Mode().IsRegular() {
		root.Close()
		return nil, fmt.Errorf("web root %s has no index.html; build the console with npm --prefix web run build", dir)
	}
	return &Handler{root: root}, nil
}

func (h *Handler) Close() error { return h.root.Close() }

// encodings are tried in this order; the first the client accepts and that exists on disk wins
var encodings = []struct{ name, ext string }{{"br", ".br"}, {"gzip", ".gz"}}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if name == "" {
		name = indexHTML
	}
	if !h.regular(name) {
		// A missing file with an extension is a broken asset reference, never a page: answering index.html there
		// would hand HTML to a script tag
		if path.Ext(name) != "" && !acceptsHTML(r) {
			http.NotFound(w, r)
			return
		}
		name = indexHTML
	}
	h.serve(w, r, name)
}

func (h *Handler) regular(name string) bool {
	st, err := h.root.Stat(name)
	return err == nil && st.Mode().IsRegular()
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request, name string) {
	hdr := w.Header()
	hdr.Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix("/"+name, assetsPrefix) {
		hdr.Set("Cache-Control", immutable)
	} else {
		hdr.Set("Cache-Control", revalidate)
	}
	ctype := mime.TypeByExtension(path.Ext(name))
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	hdr.Set("Content-Type", ctype)
	file := name
	if compressible(ctype) {
		hdr.Add("Vary", "Accept-Encoding")
		for _, e := range encodings {
			if accepts(r.Header.Get("Accept-Encoding"), e.name) && h.regular(name+e.ext) {
				file = name + e.ext
				hdr.Set("Content-Encoding", e.name)
				break
			}
		}
	}
	f, err := h.root.Open(file)
	if err != nil {
		http.Error(w, "read failed", http.StatusInternalServerError)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, "read failed", http.StatusInternalServerError)
		return
	}
	// ServeContent answers If-Modified-Since and Range against the variant actually sent
	http.ServeContent(w, r, name, st.ModTime(), f)
}

func compressible(ctype string) bool {
	for _, p := range []string{"text/", "application/javascript", "application/json", "image/svg+xml", "application/wasm"} {
		if strings.HasPrefix(ctype, p) {
			return true
		}
	}
	return false
}

// accepts reads an Accept-Encoding header; q=0 refuses a coding
func accepts(header, coding string) bool {
	for _, part := range strings.Split(header, ",") {
		tok, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if !strings.EqualFold(strings.TrimSpace(tok), coding) {
			continue
		}
		q := strings.ReplaceAll(strings.TrimSpace(params), " ", "")
		return q != "q=0" && q != "q=0.0" && q != "q=0.00" && q != "q=0.000"
	}
	return false
}

func acceptsHTML(r *http.Request) bool {
	return strings.Contains(r.Header.Get("Accept"), "text/html")
}
