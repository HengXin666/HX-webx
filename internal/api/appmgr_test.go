package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/HengXin666/HX-webx/internal/appmgr"
)

// fooHome is a home tree with one unregistered AppImage behind a stable symlink and its menu entry
func fooHome(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "home")
	for _, d := range []string{"Apps/.old", ".local/share/applications", ".local/bin", "proc"} {
		if err := os.MkdirAll(filepath.Join(root, d), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	img := filepath.Join(root, "Apps", "HX-Foo-1.1.0-x86_64.AppImage")
	if err := os.WriteFile(img, []byte("foo 1.1.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("HX-Foo-1.1.0-x86_64.AppImage", filepath.Join(root, "Apps", "HX-Foo.AppImage")); err != nil {
		t.Fatal(err)
	}
	desktop := "[Desktop Entry]\nType=Application\nName=HX-Foo\nExec=" + filepath.Join(root, "Apps", "HX-Foo.AppImage") + "\n"
	if err := os.WriteFile(filepath.Join(root, ".local/share/applications/hx-foo.desktop"), []byte(desktop), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

// fakeGitHub publishes HX-Foo v1.2.0 with a SHA256SUMS asset
func fakeGitHub(t *testing.T) *httptest.Server {
	t.Helper()
	asset := []byte("foo 1.2.0")
	sum := sha256.Sum256(asset)
	sums := hex.EncodeToString(sum[:]) + "  HX-Foo-1.2.0-x86_64.AppImage\n"
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/o/HX-Foo/releases/latest":
			_ = json.NewEncoder(w).Encode(map[string]any{"tag_name": "v1.2.0", "html_url": "https://example.invalid/v1.2.0", "assets": []map[string]any{
				{"name": "HX-Foo-1.2.0-x86_64.AppImage", "browser_download_url": srv.URL + "/dl/img", "size": len(asset)},
				{"name": "SHA256SUMS", "browser_download_url": srv.URL + "/dl/sums", "size": len(sums)},
			}})
		case "/dl/img":
			_, _ = w.Write(asset)
		case "/dl/sums":
			_, _ = w.Write([]byte(sums))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestAppManagerRoutes(t *testing.T) {
	h := newHarness(t)
	h.call("GET", "/api/apps/scan", nil, 503)

	root := fooHome(t)
	gh := fakeGitHub(t)
	m, err := appmgr.New(appmgr.Config{Home: root, ProcRoot: filepath.Join(root, "proc"), PathDirs: []string{filepath.Join(root, ".local/bin")},
		GitHub: appmgr.GitHubConfig{API: gh.URL}}, h.st)
	if err != nil {
		t.Fatal(err)
	}
	h.srv.AppMgr = m

	rep := decode[appmgr.Report](t, h.call("GET", "/api/apps/scan", nil, 200).Data)
	if c, ok := rep.Lookup("hx-foo"); !ok || c.Registered != "" || c.Version != "1.1.0" {
		t.Fatalf("scan = %+v", rep)
	}

	h.call("POST", "/api/apps/register", map[string]any{}, 400)
	h.call("POST", "/api/apps/register", map[string]any{"key": "hx-foo", "id": "Bad Id"}, 400)
	reg := decode[map[string]any](t, h.call("POST", "/api/apps/register", map[string]any{"key": "hx-foo", "repo": "o/HX-Foo", "sums": "SHA256SUMS"}, 200).Data)
	if a := reg["app"].(map[string]any); a["id"] != "hx-foo" || a["version"] != "1.1.0" || a["unit"] != "hx-app-hx-foo.service" {
		t.Fatalf("register = %v", reg)
	}
	h.call("POST", "/api/apps/register", map[string]any{"key": "hx-foo"}, 400)

	list := decode[map[string]any](t, h.call("GET", "/api/apps", nil, 200).Data)
	if list["manager"] != true {
		t.Fatalf("list = %v", list)
	}
	apps := list["apps"].([]any)
	if len(apps) != 1 {
		t.Fatalf("apps = %v", apps)
	}
	if mw := apps[0].(map[string]any)["managed"].(map[string]any); mw["version"] != "1.1.0" || mw["updatable"] != true {
		t.Fatalf("managed = %v", mw)
	}

	chk := decode[appmgr.CheckResult](t, h.call("POST", "/api/apps/hx-foo/check", nil, 200).Data)
	if chk.Latest != "1.2.0" || !chk.Newer {
		t.Fatalf("check = %+v", chk)
	}
	up := decode[appmgr.UpdateResult](t, h.call("POST", "/api/apps/hx-foo/update", map[string]any{}, 200).Data)
	if up.From != "1.1.0" || up.To != "1.2.0" || !up.Changed || up.Verified != "sha256" {
		t.Fatalf("update = %+v", up)
	}
	if target, _ := os.Readlink(filepath.Join(root, "Apps", "HX-Foo.AppImage")); target != "HX-Foo-1.2.0-x86_64.AppImage" {
		t.Fatalf("symlink -> %s", target)
	}
	back := decode[appmgr.UpdateResult](t, h.call("POST", "/api/apps/hx-foo/rollback", map[string]any{}, 200).Data)
	if back.To != "1.1.0" || back.Method != "rollback" {
		t.Fatalf("rollback = %+v", back)
	}

	h.call("POST", "/api/apps/nobody/check", nil, 404)
	h.call("POST", "/api/apps/Bad%20Id/check", nil, 400)
	h.call("POST", "/api/apps/trash", map[string]any{"paths": []string{"/etc/passwd"}}, 400)
	h.call("POST", "/api/apps/trash", map[string]any{}, 400)

	// One delete path: the declaration and the manager's row go together
	h.call("DELETE", "/api/apps/hx-foo", nil, 200)
	h.call("GET", "/api/apps/hx-foo", nil, 404)
	h.call("DELETE", "/api/apps/hx-foo", nil, 404)
	rows, err := h.st.ManagedApps(context.Background())
	if err != nil || len(rows) != 0 {
		t.Fatalf("manager rows after delete = %v, %v", rows, err)
	}
}

func TestConsoleFallbackLeavesAPIAlone(t *testing.T) {
	h := newHarness(t)
	h.srv.Web = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("console")) })
	h.h = h.srv.Handler()
	for _, p := range []string{"/", "/services/x/logs", "/apiary", "/proxyless"} {
		if w := h.do("GET", p, nil); w.Code != 200 || w.Body.String() != "console" {
			t.Fatalf("%s = %d %q", p, w.Code, w.Body.String())
		}
	}
	for _, p := range []string{"/api/nope", "/api", "/proxy"} {
		if w := h.do("GET", p, nil); w.Code == 200 && w.Body.String() == "console" {
			t.Fatalf("%s reached the console", p)
		}
	}
	// The console is public; the API behind it still needs a login from a remote peer
	if w := h.do("GET", "/services", nil, remote); w.Code != 200 {
		t.Fatalf("console from remote = %d", w.Code)
	}
	h.call("GET", "/api/services", nil, 401, remote)
}
