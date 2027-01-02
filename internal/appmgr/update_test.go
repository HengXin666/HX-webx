package appmgr

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/hxapp"
	"github.com/HengXin666/HX-webx/internal/units"
)

func fooHome(t *testing.T) *home {
	h := newHome(t)
	h.write("Apps/HX-Foo-1.1.0-x86_64.AppImage", "foo 1.1.0", 0o755)
	h.link("Apps/HX-Foo.AppImage", "HX-Foo-1.1.0-x86_64.AppImage")
	h.write(".local/share/applications/hx-foo.desktop", "[Desktop Entry]\nType=Application\nName=HX-Foo\nExec="+h.p("Apps/HX-Foo.AppImage")+"\n", 0o644)
	return h
}

func linkTarget(t *testing.T, p string) string {
	t.Helper()
	s, err := os.Readlink(p)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func noParts(t *testing.T, dir string) {
	t.Helper()
	matches, _ := filepath.Glob(filepath.Join(dir, ".hx-webx-*"))
	if len(matches) > 0 {
		t.Fatalf("temp files left: %v", matches)
	}
}

func TestRegisterCandidateUpdateRollback(t *testing.T) {
	h := fooHome(t)
	rs := newReleaseServer(t)
	u := &fakeUnits{active: map[string]units.ActiveState{}}
	m, _ := newManager(t, h, u, rs.URL)
	ctx := context.Background()

	v, _, err := m.RegisterCandidate(ctx, "hx-foo", AddOptions{Repo: "o/HX-Foo", Sums: "SHA256SUMS"})
	if err != nil {
		t.Fatal(err)
	}
	if v.ID != "hx-foo" || v.Version != "1.1.0" || v.Unit != "hx-app-hx-foo.service" || v.Manifest.Update.GitHub.Asset != "HX-Foo-*.AppImage" {
		t.Fatalf("registered %+v", v)
	}
	if tr := v.App.Runner.(app.Transient); tr.Exec[0] != h.p("Apps/HX-Foo.AppImage") {
		t.Fatalf("runs %v, want the stable symlink", tr.Exec)
	}
	if _, _, err := m.RegisterCandidate(ctx, "hx-foo", AddOptions{}); err == nil {
		t.Fatal("registering a registered candidate twice must fail")
	}
	rep, _ := m.Scan(ctx)
	if c, _ := rep.Lookup("hx-foo"); c.Registered != "hx-foo" {
		t.Fatalf("scan after register: %+v", c)
	}

	rs.publish("v1.2.0", map[string][]byte{"HX-Foo-1.2.0-x86_64.AppImage": []byte("foo 1.2.0")}, true, "")
	u.active["hx-app-hx-foo.service"] = units.Active
	res, err := m.Update(ctx, "hx-foo", UpdateOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if res.From != "1.1.0" || res.To != "1.2.0" || !res.Changed || res.Verified != "sha256" || res.Restarted {
		t.Fatalf("update %+v", res)
	}
	if len(u.restarted) != 0 {
		t.Fatal("a running app is restarted only when asked")
	}
	if got := linkTarget(t, h.p("Apps/HX-Foo.AppImage")); got != "HX-Foo-1.2.0-x86_64.AppImage" {
		t.Fatalf("link -> %s", got)
	}
	if res.Previous != h.p("Apps/.old/HX-Foo-1.1.0-x86_64.AppImage") {
		t.Fatalf("previous kept at %s", res.Previous)
	}
	if fi, err := os.Stat(h.p("Apps/HX-Foo-1.2.0-x86_64.AppImage")); err != nil || fi.Mode().Perm() != 0o755 {
		t.Fatalf("new build %v %v", fi, err)
	}
	noParts(t, h.p("Apps"))

	// Unchanged release: the ETag turns the next check into a 304
	hits := rs.apiHits
	res, err = m.Update(ctx, "hx-foo", UpdateOptions{})
	if err != nil || res.Changed || rs.notMod != 1 || rs.apiHits != hits+1 {
		t.Fatalf("second update %+v %v, 304s %d", res, err, rs.notMod)
	}

	res, err = m.Rollback(ctx, "hx-foo", UpdateOptions{Restart: true})
	if err != nil {
		t.Fatal(err)
	}
	if res.To != "1.1.0" || linkTarget(t, h.p("Apps/HX-Foo.AppImage")) != "HX-Foo-1.1.0-x86_64.AppImage" || !res.Restarted {
		t.Fatalf("rollback %+v", res)
	}
	if len(u.restarted) != 1 || u.restarted[0] != "hx-app-hx-foo.service" {
		t.Fatalf("restarts %v", u.restarted)
	}
	if _, err := os.Stat(h.p("Apps/.old/HX-Foo-1.2.0-x86_64.AppImage")); err != nil {
		t.Fatal("the build rolled back from stays in .old")
	}
	res, err = m.Rollback(ctx, "hx-foo", UpdateOptions{})
	if err != nil || res.To != "1.2.0" {
		t.Fatalf("a second rollback undoes the first: %+v %v", res, err)
	}

	// Stopped app: an update never starts it
	delete(u.active, "hx-app-hx-foo.service")
	rs.publish("v1.3.0", map[string][]byte{"HX-Foo-1.3.0-x86_64.AppImage": []byte("foo 1.3.0")}, true, "")
	if res, err = m.Update(ctx, "hx-foo", UpdateOptions{Restart: true}); err != nil || res.Restarted || res.To != "1.3.0" {
		t.Fatalf("update of a stopped app %+v %v", res, err)
	}

	if err := m.Remove(ctx, "hx-foo"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(h.p("Apps/HX-Foo-1.3.0-x86_64.AppImage")); err != nil {
		t.Fatal("remove unregisters only; files stay")
	}
}

func TestUpdateRefusesBadDownloads(t *testing.T) {
	h := fooHome(t)
	rs := newReleaseServer(t)
	m, _ := newManager(t, h, nil, rs.URL)
	ctx := context.Background()
	mf := hxapp.Manifest{ID: "hx-foo", Name: "HX-Foo", Kind: app.KindDesktop, Launch: hxapp.AppImage{Name: "HX-Foo"},
		Update: &hxapp.Update{GitHub: &hxapp.GitHub{Repo: "o/HX-Foo", Asset: "HX-Foo-*-x86_64.AppImage", Sums: "SHA256SUMS"}}}
	if _, err := m.Register(ctx, mf, "manifest"); err != nil {
		t.Fatal(err)
	}
	rs.publish("v2.0.0", map[string][]byte{"HX-Foo-2.0.0-x86_64.AppImage": []byte("evil")}, true, "HX-Foo-2.0.0-x86_64.AppImage")
	if _, err := m.Update(ctx, "hx-foo", UpdateOptions{}); err == nil || !strings.Contains(err.Error(), "does not match") {
		t.Fatalf("checksum mismatch must fail, got %v", err)
	}
	if got := linkTarget(t, h.p("Apps/HX-Foo.AppImage")); got != "HX-Foo-1.1.0-x86_64.AppImage" {
		t.Fatalf("link moved to %s after a failed update", got)
	}
	if _, err := os.Stat(h.p("Apps/HX-Foo-2.0.0-x86_64.AppImage")); !os.IsNotExist(err) {
		t.Fatal("a rejected download must not land in the apps dir")
	}
	noParts(t, h.p("Apps"))

	rs.publish("v2.0.0", map[string][]byte{"HX-Foo-2.0.0-x86_64.AppImage": []byte("ok"), "HX-Foo-2.0.0-aarch64.AppImage": []byte("arm")}, true, "")
	mf.Update.GitHub.Asset = "HX-Foo-*.AppImage"
	if _, err := m.Register(ctx, mf, "manifest"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Update(ctx, "hx-foo", UpdateOptions{}); err == nil || !strings.Contains(err.Error(), "2 assets") {
		t.Fatalf("an ambiguous asset glob must fail, got %v", err)
	}

	rs.limited = true
	var rl RateLimitError
	if _, err := m.Check(ctx, "hx-foo"); !errors.As(err, &rl) || rl.Reset.IsZero() {
		t.Fatalf("rate limit: %v", err)
	}
	if rs.sawToken != "" {
		t.Fatal("no token is sent when none is configured")
	}
}

func TestUpdateByScript(t *testing.T) {
	h := fooHome(t)
	rs := newReleaseServer(t)
	m, _ := newManager(t, h, nil, rs.URL)
	ctx := context.Background()
	log := filepath.Join(filepath.Dir(h.root), "script.log")
	// The script does what hx-appimage-install.sh does: new file, symlink switched
	script := h.write("bin/update.sh", `#!/bin/sh
echo "args=$* apps=$APPS_DIR app=$HX_WEBX_APP" >> `+log+`
printf 'foo 1.5.0' > "$APPS_DIR/HX-Foo-1.5.0-x86_64.AppImage"
ln -sfn HX-Foo-1.5.0-x86_64.AppImage "$APPS_DIR/HX-Foo.AppImage"
`, 0o755)
	mf := hxapp.Manifest{ID: "hx-foo", Name: "HX-Foo", Kind: app.KindDesktop, Launch: hxapp.AppImage{Name: "HX-Foo"},
		Update: &hxapp.Update{GitHub: &hxapp.GitHub{Repo: "o/HX-Foo"}, Script: &hxapp.Script{Path: script, Args: []string{"--force"}}}}
	if _, err := m.Register(ctx, mf, "manifest"); err != nil {
		t.Fatal(err)
	}
	rs.publish("v1.1.0", map[string][]byte{}, false, "")
	res, err := m.Update(ctx, "hx-foo", UpdateOptions{})
	if err != nil || res.Changed {
		t.Fatalf("not newer: the script must not run: %+v %v", res, err)
	}
	if _, err := os.Stat(log); !os.IsNotExist(err) {
		t.Fatal("script ran although the release is not newer")
	}
	rs.publish("v1.5.0", map[string][]byte{}, false, "")
	if res, err = m.Update(ctx, "hx-foo", UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if res.Method != "script" || res.To != "1.5.0" {
		t.Fatalf("script update %+v", res)
	}
	b, _ := os.ReadFile(log)
	if want := "args=--force apps=" + h.p("Apps") + " app=hx-foo"; strings.TrimSpace(string(b)) != want {
		t.Fatalf("script saw %q, want %q", b, want)
	}

	// A script that is a release asset runs only when the release's sums vouch for it
	marker := filepath.Join(filepath.Dir(h.root), "asset-ran")
	body := []byte("touch " + marker + "\n")
	mf.Update = &hxapp.Update{GitHub: &hxapp.GitHub{Repo: "o/HX-Foo", Sums: "SHA256SUMS"}, Script: &hxapp.Script{Asset: "update.sh"}}
	if _, err := m.Register(ctx, mf, "manifest"); err != nil {
		t.Fatal(err)
	}
	rs.publish("v1.6.0", map[string][]byte{"update.sh": body}, true, "update.sh")
	if _, err := m.Update(ctx, "hx-foo", UpdateOptions{}); err == nil {
		t.Fatal("a script asset that does not match the sums must not run")
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("tampered script ran")
	}
	rs.publish("v1.6.0", map[string][]byte{"update.sh": body}, true, "")
	if _, err := m.Update(ctx, "hx-foo", UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("verified script asset did not run")
	}
}

func TestRegisterCandidateCreatesStableLinkOnly(t *testing.T) {
	h := newHome(t)
	h.write("Apps/HX-Solo-0.9-x86_64.AppImage", "solo", 0o755)
	m, _ := newManager(t, h, nil, "")
	v, notes, err := m.RegisterCandidate(context.Background(), "hx-solo", AddOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := linkTarget(t, h.p("Apps/HX-Solo.AppImage")); got != "HX-Solo-0.9-x86_64.AppImage" || len(notes) != 1 || v.Version != "0.9" {
		t.Fatalf("link %s notes %v version %q", got, notes, v.Version)
	}
	if _, err := m.Update(context.Background(), "hx-solo", UpdateOptions{}); !errors.Is(err, ErrNoUpdate) {
		t.Fatalf("no repo means no update source: %v", err)
	}
}
