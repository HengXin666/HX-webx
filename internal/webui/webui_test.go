package webui

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func dist(t *testing.T) string {
	t.Helper()
	d := t.TempDir()
	files := map[string]string{
		"index.html":              "<!doctype html><title>console</title>",
		"favicon.svg":             "<svg/>",
		"assets/app-abc123.js":    "console.log(1)",
		"assets/app-abc123.js.br": "BR",
		"assets/app-abc123.js.gz": "GZ",
		"assets/style-def.css":    "body{}",
	}
	for name, body := range files {
		p := filepath.Join(d, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// A file outside the root that a symlink points at must never be served
	outside := filepath.Join(t.TempDir(), "secret.txt")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(d, "leak.txt")); err != nil {
		t.Fatal(err)
	}
	return d
}

func get(t *testing.T, h http.Handler, method, path string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, nil)
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestServeConsole(t *testing.T) {
	h, err := New(dist(t))
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	html := map[string]string{"Accept": "text/html,application/xhtml+xml"}
	cases := []struct {
		name, method, path string
		hdr                map[string]string
		status             int
		body, cache, enc   string
		ctype              string
	}{
		{"root is index", "GET", "/", html, 200, "console", revalidate, "", "text/html"},
		{"deep link falls back", "GET", "/services/hx-pxy/logs?tail=200", html, 200, "console", revalidate, "", "text/html"},
		{"deep link without Accept", "GET", "/groups/infra", nil, 200, "console", revalidate, "", "text/html"},
		{"dotted name in a route", "GET", "/services/my.app/overview", html, 200, "console", revalidate, "", "text/html"},
		{"hashed asset is immutable", "GET", "/assets/style-def.css", nil, 200, "body{}", immutable, "", "text/css"},
		{"brotli preferred", "GET", "/assets/app-abc123.js", map[string]string{"Accept-Encoding": "gzip, deflate, br"}, 200, "BR", immutable, "br", "text/javascript"},
		{"gzip when br refused", "GET", "/assets/app-abc123.js", map[string]string{"Accept-Encoding": "br;q=0, gzip"}, 200, "GZ", immutable, "gzip", "text/javascript"},
		{"identity otherwise", "GET", "/assets/app-abc123.js", nil, 200, "console.log(1)", immutable, "", "text/javascript"},
		{"missing asset is 404, not index", "GET", "/assets/gone-999.js", nil, 404, "", "", "", ""},
		{"public file revalidates", "GET", "/favicon.svg", nil, 200, "<svg/>", revalidate, "", "image/svg+xml"},
		{"traversal stays inside", "GET", "/../../etc/passwd", html, 200, "console", revalidate, "", "text/html"},
		{"symlink out of root refused", "GET", "/leak.txt", nil, 404, "", "", "", ""},
		{"head works", "HEAD", "/", nil, 200, "", revalidate, "", "text/html"},
		{"post refused", "POST", "/", nil, 405, "", "", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			w := get(t, h, c.method, c.path, c.hdr)
			if w.Code != c.status {
				t.Fatalf("status %d, want %d: %s", w.Code, c.status, w.Body.String())
			}
			if c.body != "" && !strings.Contains(w.Body.String(), c.body) {
				t.Fatalf("body %q, want %q", w.Body.String(), c.body)
			}
			if c.body == "" && c.status == 404 && strings.Contains(w.Body.String(), "secret") {
				t.Fatal("served a file outside the root")
			}
			if got := w.Header().Get("Cache-Control"); c.cache != "" && got != c.cache {
				t.Fatalf("Cache-Control %q, want %q", got, c.cache)
			}
			if got := w.Header().Get("Content-Encoding"); got != c.enc {
				t.Fatalf("Content-Encoding %q, want %q", got, c.enc)
			}
			if got := w.Header().Get("Content-Type"); c.ctype != "" && !strings.HasPrefix(got, c.ctype) {
				t.Fatalf("Content-Type %q, want %q", got, c.ctype)
			}
		})
	}
}

func TestCompressedVariantVaries(t *testing.T) {
	h, err := New(dist(t))
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	w := get(t, h, "GET", "/assets/app-abc123.js", nil)
	if w.Header().Get("Vary") != "Accept-Encoding" {
		t.Fatalf("Vary = %q", w.Header().Get("Vary"))
	}
}

func TestNewNeedsIndex(t *testing.T) {
	if _, err := New(t.TempDir()); err == nil || !strings.Contains(err.Error(), "index.html") {
		t.Fatalf("empty dir: %v", err)
	}
	if _, err := New(filepath.Join(t.TempDir(), "nope")); err == nil {
		t.Fatal("missing dir accepted")
	}
}
