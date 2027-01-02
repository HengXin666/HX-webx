package appmgr

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/units"
)

// home is a fake home tree under t.TempDir; nothing outside it is read except what a test points at
type home struct {
	t    *testing.T
	root string
	proc string
}

func newHome(t *testing.T) *home {
	d := t.TempDir()
	h := &home{t: t, root: filepath.Join(d, "home"), proc: filepath.Join(d, "proc")}
	for _, p := range []string{"Apps/.old", ".local/share/applications", ".local/bin", ".config/systemd/user", ".local/share/systemd/user"} {
		h.mkdir(p)
	}
	h.mkdir("../proc")
	return h
}

func (h *home) p(rel string) string { return filepath.Join(h.root, rel) }

func (h *home) mkdir(rel string) {
	if err := os.MkdirAll(h.p(rel), 0o755); err != nil {
		h.t.Fatal(err)
	}
}

func (h *home) write(rel, body string, mode os.FileMode) string {
	p := h.p(rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), mode); err != nil {
		h.t.Fatal(err)
	}
	return p
}

func (h *home) link(rel, target string) {
	if err := os.Symlink(target, h.p(rel)); err != nil {
		h.t.Fatal(err)
	}
}

// process fakes /proc/<pid> with an exe symlink
func (h *home) process(pid, exe string) {
	dir := filepath.Join(h.proc, pid)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		h.t.Fatal(err)
	}
	if err := os.Symlink(exe, filepath.Join(dir, "exe")); err != nil {
		h.t.Fatal(err)
	}
}

// tree lists every path with its link target or content hash, to prove a scan wrote nothing
func (h *home) tree() string {
	var lines []string
	_ = filepath.WalkDir(filepath.Dir(h.root), func(p string, d fs.DirEntry, err error) error {
		if err != nil || strings.Contains(p, "hx-webxd.db") {
			return nil
		}
		line := p
		if d.Type()&fs.ModeSymlink != 0 {
			t, _ := os.Readlink(p)
			line += " -> " + t
		} else if d.Type().IsRegular() {
			b, _ := os.ReadFile(p)
			s := sha256.Sum256(b)
			line += " " + hex.EncodeToString(s[:4])
		}
		lines = append(lines, line)
		return nil
	})
	sort.Strings(lines)
	return strings.Join(lines, "\n")
}

// fakeUnits answers List and Show from a map and records restarts
type fakeUnits struct {
	mu        sync.Mutex
	active    map[string]units.ActiveState
	restarted []string
}

func (f *fakeUnits) List(_ context.Context, _ ...string) ([]units.Listed, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []units.Listed
	for u, a := range f.active {
		out = append(out, units.Listed{Unit: u, Active: a, Sub: "running"})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Unit < out[j].Unit })
	return out, nil
}

func (f *fakeUnits) Show(_ context.Context, names ...string) ([]units.Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []units.Status
	for _, n := range names {
		a, ok := f.active[n]
		if !ok {
			a = units.Inactive
		}
		out = append(out, units.Status{Unit: n, Loaded: ok, Active: a})
	}
	return out, nil
}

func (f *fakeUnits) Restart(_ context.Context, unit string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.restarted = append(f.restarted, unit)
	return nil
}

func newManager(t *testing.T, h *home, u *fakeUnits, api string) (*Manager, *store.Store) {
	t.Helper()
	st, err := store.Open(context.Background(), filepath.Join(filepath.Dir(h.root), "data"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	cfg := Config{Home: h.root, ProcRoot: h.proc, PathDirs: []string{h.p(".local/bin")}, GitHub: GitHubConfig{API: api},
		Now: func() time.Time { return time.Unix(1767340800, 0) }}
	if u != nil {
		cfg.Units = u
	}
	m, err := New(cfg, st)
	if err != nil {
		t.Fatal(err)
	}
	return m, st
}

// releaseServer is a fake GitHub: the API answers with an ETag and 304s, assets are served from files
type releaseServer struct {
	*httptest.Server
	mu       sync.Mutex
	release  map[string]any
	files    map[string][]byte
	apiHits  int
	notMod   int
	sawToken string
	limited  bool
}

func newReleaseServer(t *testing.T) *releaseServer {
	rs := &releaseServer{files: map[string][]byte{}}
	rs.Server = httptest.NewServer(http.HandlerFunc(rs.serve))
	t.Cleanup(rs.Close)
	return rs
}

// publish sets the latest release of o/HX-Foo; sums lists each asset unless tamper names one to list wrong
func (rs *releaseServer) publish(tag string, assets map[string][]byte, withSums bool, tamper string) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	var list []map[string]any
	var sums strings.Builder
	names := make([]string, 0, len(assets))
	for n := range assets {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		b := assets[n]
		rs.files[n] = b
		s := sha256.Sum256(b)
		if n == tamper {
			s = sha256.Sum256([]byte("tampered"))
		}
		sums.WriteString(hex.EncodeToString(s[:]) + "  " + n + "\n")
		list = append(list, map[string]any{"name": n, "browser_download_url": rs.URL + "/dl/" + n, "size": len(b)})
	}
	if withSums {
		rs.files["SHA256SUMS"] = []byte(sums.String())
		list = append(list, map[string]any{"name": "SHA256SUMS", "browser_download_url": rs.URL + "/dl/SHA256SUMS", "size": sums.Len()})
	}
	rs.release = map[string]any{"tag_name": tag, "html_url": "https://example.invalid/" + tag, "assets": list}
}

func (rs *releaseServer) serve(w http.ResponseWriter, r *http.Request) {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	if name, ok := strings.CutPrefix(r.URL.Path, "/dl/"); ok {
		if b, ok := rs.files[name]; ok {
			_, _ = w.Write(b)
			return
		}
		http.NotFound(w, r)
		return
	}
	if r.URL.Path != "/repos/o/HX-Foo/releases/latest" {
		http.NotFound(w, r)
		return
	}
	rs.apiHits++
	rs.sawToken = r.Header.Get("Authorization")
	if rs.limited {
		w.Header().Set("X-RateLimit-Remaining", "0")
		w.Header().Set("X-RateLimit-Reset", "1767344400")
		w.WriteHeader(http.StatusForbidden)
		return
	}
	b, _ := json.Marshal(rs.release)
	s := sha256.Sum256(b)
	etag := `"` + hex.EncodeToString(s[:8]) + `"`
	if r.Header.Get("If-None-Match") == etag {
		rs.notMod++
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("ETag", etag)
	_, _ = w.Write(b)
}
