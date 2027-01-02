package appmgr

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/HengXin666/HX-webx/internal/units"
)

// messyHome is the owner's layout in miniature: versioned AppImages with a stable symlink, .old, menu entries and units
func messyHome(t *testing.T) *home {
	h := newHome(t)
	h.write("Apps/HX-Foo-1.0.0-x86_64.AppImage", "foo 1.0.0", 0o755)
	h.write("Apps/HX-Foo-1.1.0-x86_64.AppImage", "foo 1.1.0", 0o755)
	h.link("Apps/HX-Foo.AppImage", "HX-Foo-1.1.0-x86_64.AppImage")
	for _, v := range []string{"0.1.0", "0.2.0", "0.3.0", "0.4.0", "0.5.0"} {
		h.write("Apps/.old/HX-Foo-"+v+"-x86_64.AppImage", "foo "+v, 0o755)
	}
	h.write("Apps/HX-Bar-2.0-x86_64.AppImage", "bar 2.0", 0o755)
	h.write("Apps/HX-Bar-2.1-x86_64.AppImage", "bar 2.1", 0o755)
	h.link("Apps/HX-Gone.AppImage", "HX-Gone-1.0-x86_64.AppImage")
	h.write("Apps/.old/HX-Dead-1.0-x86_64.AppImage", "dead", 0o755)

	h.write(".local/share/applications/hx-foo.desktop", "[Desktop Entry]\nType=Application\nName=HX-Foo\nIcon=hx-foo\nExec="+h.p("Apps/HX-Foo.AppImage")+" %U\n", 0o644)
	h.write(".local/share/applications/hx-ghost.desktop", "[Desktop Entry]\nType=Application\nName=HX-Ghost\nExec="+h.p("Apps/HX-Ghost.AppImage")+"\n", 0o644)
	h.write(".local/share/applications/firefox.desktop", "[Desktop Entry]\nType=Application\nName=Firefox\nExec=/usr/bin/firefox %u\n", 0o644)

	h.write(".local/bin/hx-island", "#!/bin/sh\n", 0o755)
	h.write(".local/share/applications/hx-island.desktop", "[Desktop Entry]\nType=Application\nName=HX-Island\nExec=hx-island\nNoDisplay=true\n", 0o644)
	h.write(".local/share/systemd/user/hx-island.service", "[Unit]\nDescription=HX-Island\n[Service]\nExecStart="+h.p(".local/bin/hx-island")+"\n", 0o644)
	h.write(".config/systemd/user/hx-tokeid.service", "[Unit]\nDescription=HX Tokei window time daemon\n[Service]\nType=dbus\nBusName=org.hx.Tokei1\nExecStart=@LAUNCH@\n", 0o644)
	h.write(".config/systemd/user/hx-webx.service", "[Service]\nExecStart=/missing\n", 0o644)

	h.process("4242", h.p("Apps/HX-Foo-1.1.0-x86_64.AppImage"))
	return h
}

func findingsBy(rep Report) map[string][]Finding {
	out := map[string][]Finding{}
	for _, f := range rep.Findings {
		out[f.App+" "+string(f.Kind)] = append(out[f.App+" "+string(f.Kind)], f)
	}
	return out
}

func TestScanClassifiesAndWritesNothing(t *testing.T) {
	h := messyHome(t)
	u := &fakeUnits{active: map[string]units.ActiveState{"hx-app-old.service": units.Active, "hx-island.service": units.Active}}
	m, _ := newManager(t, h, u, "")
	before := h.tree()
	rep, err := m.Scan(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if after := h.tree(); after != before {
		t.Fatalf("scan changed the tree\nbefore:\n%s\nafter:\n%s", before, after)
	}
	foo, ok := rep.Lookup("hx-foo")
	if !ok || foo.Version != "1.1.0" || !foo.Running || foo.DesktopID != "hx-foo" || foo.AppImage != h.p("Apps/HX-Foo.AppImage") {
		t.Fatalf("hx-foo candidate %+v", foo)
	}
	island, _ := rep.Lookup("hx-island")
	if island.Unit != "hx-island.service" || island.DesktopID != "hx-island" || !island.Running {
		t.Fatalf("menu entry and unit running the same program must be one app: %+v", island)
	}
	if _, ok := rep.Lookup("firefox"); ok {
		t.Fatal("a non-HX menu entry is not a candidate")
	}
	if _, ok := rep.Lookup("hx-webx"); ok {
		t.Fatal("hx-webx's own unit is never a candidate")
	}

	f := findingsBy(rep)
	want := map[string][]string{
		"hx-foo stale":         {h.p("Apps/HX-Foo-1.0.0-x86_64.AppImage")},
		"hx-bar duplicate":     {h.p("Apps/HX-Bar-2.0-x86_64.AppImage")},
		"hx-gone broken-link":  {h.p("Apps/HX-Gone.AppImage")},
		"hx-ghost orphan-menu": {h.p(".local/share/applications/hx-ghost.desktop")},
		"hx-dead stale":        {h.p("Apps/.old/HX-Dead-1.0-x86_64.AppImage")},
	}
	for key, paths := range want {
		got, hit := f[key], false
		for _, g := range got {
			hit = hit || reflect.DeepEqual(g.Trash, paths)
		}
		if !hit {
			t.Errorf("%s: got %+v, want trash %v", key, got, paths)
		}
	}
	// .old keeps the newest 3 of each app; older ones are stale, reported as a second hx-foo stale finding
	var oldStale []string
	for _, x := range rep.Findings {
		if x.App == "hx-foo" && x.Kind == Stale && strings.Contains(x.Reason, ".old") {
			oldStale = x.Trash
		}
	}
	sort.Strings(oldStale)
	if !reflect.DeepEqual(oldStale, []string{h.p("Apps/.old/HX-Foo-0.1.0-x86_64.AppImage"), h.p("Apps/.old/HX-Foo-0.2.0-x86_64.AppImage")}) {
		t.Errorf(".old stale = %v", oldStale)
	}
	var tokei, loaded *Finding
	for i, x := range rep.Findings {
		if x.Kind == OrphanUnit && strings.HasSuffix(x.Paths[0], "hx-tokeid.service") {
			tokei = &rep.Findings[i]
		}
		if x.Kind == OrphanUnit && x.Paths[0] == "hx-app-old.service" {
			loaded = &rep.Findings[i]
		}
	}
	if tokei == nil || len(tokei.Trash) != 1 {
		t.Errorf("unit with an unfilled ExecStart template must be an orphan unit: %+v", tokei)
	}
	if loaded == nil || len(loaded.Trash) != 0 {
		t.Errorf("a running transient unit nobody claims is reported and never trashable: %+v", loaded)
	}
	for _, key := range []string{"hx-foo", "hx-bar", "hx-island"} {
		if len(f[key+" unregistered"]) != 1 {
			t.Errorf("%s should be unregistered", key)
		}
	}
	if len(f["hx-dead unregistered"]) != 0 {
		t.Error("an app with only .old builds is stale, not an unregistered app")
	}
}

func TestTrashOnlyMovesReportedFiles(t *testing.T) {
	h := messyHome(t)
	m, _ := newManager(t, h, nil, "")
	ctx := context.Background()
	current := h.p("Apps/HX-Foo-1.1.0-x86_64.AppImage")
	stale := h.p("Apps/HX-Foo-1.0.0-x86_64.AppImage")
	if _, err := m.Trash(ctx, []string{stale, current}); err == nil {
		t.Fatal("trashing the current build must be refused")
	}
	if _, err := os.Stat(stale); err != nil {
		t.Fatal("a refused call must move nothing, not even the valid path")
	}
	moved, err := m.Trash(ctx, []string{stale, h.p(".local/share/applications/hx-ghost.desktop")})
	if err != nil {
		t.Fatal(err)
	}
	if len(moved) != 2 {
		t.Fatalf("moved %+v", moved)
	}
	for _, mv := range moved {
		if _, err := os.Stat(mv.From); !os.IsNotExist(err) {
			t.Errorf("%s still in place", mv.From)
		}
		if _, err := os.Stat(mv.To); err != nil {
			t.Errorf("%s not in the trash: %v", mv.To, err)
		}
		info, err := os.ReadFile(mv.Info)
		if err != nil || !strings.Contains(string(info), "Path="+mv.From) {
			t.Errorf("trashinfo %q %v", info, err)
		}
	}
	if filepath.Dir(moved[0].To) != filepath.Join(h.p(".local/share/Trash"), "files") {
		t.Errorf("trash dir %s", moved[0].To)
	}
}

func TestSplitAndCompareVersions(t *testing.T) {
	for file, want := range map[string][2]string{
		"HX-MiteMite-0.3.0-r42-x86_64.AppImage": {"HX-MiteMite", "0.3.0-r42"},
		"HX-Pxy-0.3.23-x86_64.AppImage":         {"HX-Pxy", "0.3.23"},
		"HX-Pxy.AppImage":                       {"HX-Pxy", ""},
		"HX-UI-Qt-Demo-v1.2.AppImage":           {"HX-UI-Qt-Demo", "1.2"},
	} {
		n, v := SplitAppImage(file)
		if n != want[0] || v != want[1] {
			t.Errorf("%s: %q %q", file, n, v)
		}
	}
	ordered := []string{"0.9.9", "1.0.0-rc1", "1.0.0", "1.0.0-r1", "1.0.0-r2", "1.0.0-r10", "1.0.1", "v1.10.0"}
	for i := 0; i+1 < len(ordered); i++ {
		if CompareVersions(ordered[i], ordered[i+1]) >= 0 || CompareVersions(ordered[i+1], ordered[i]) <= 0 {
			t.Errorf("%s should sort before %s", ordered[i], ordered[i+1])
		}
	}
	if CompareVersions("v1.2.3", "1.2.3") != 0 {
		t.Error("a leading v is ignored")
	}
}
