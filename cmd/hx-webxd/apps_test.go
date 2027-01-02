package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The CLI runs against a fake home (HOME and XDG_* point into t.TempDir) and never asks systemd
func TestAppCLI(t *testing.T) {
	d := t.TempDir()
	home := filepath.Join(d, "home")
	for _, p := range []string{"Apps/.old", ".local/share/applications"} {
		if err := os.MkdirAll(filepath.Join(home, p), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local/share"))
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("APPS_DIR", "")
	write := func(rel, body string) string {
		p := filepath.Join(home, rel)
		if err := os.WriteFile(p, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	write("Apps/HX-Foo-1.0-x86_64.AppImage", "a")
	write("Apps/HX-Foo-1.1-x86_64.AppImage", "b")
	if err := os.Symlink("HX-Foo-1.1-x86_64.AppImage", filepath.Join(home, "Apps/HX-Foo.AppImage")); err != nil {
		t.Fatal(err)
	}
	manifest := write("hxapp.json", `{"hxapp": 1, "id": "hx-foo", "name": "HX-Foo", "launch": {"appimage": {"name": "HX-Foo"}}}`)
	data := filepath.Join(d, "data")
	cli := func(args ...string) (string, int) {
		var out, errb bytes.Buffer
		code := run(append(args, "--data-dir", data, "--no-units"), &out, &errb)
		return out.String() + errb.String(), code
	}

	out, code := cli("app", "scan")
	if code != 0 || !strings.Contains(out, "unregistered hx-foo") || !strings.Contains(out, "stale hx-foo") || !strings.Contains(out, "* "+filepath.Join(home, "Apps/HX-Foo-1.0-x86_64.AppImage")) {
		t.Fatalf("scan (%d):\n%s", code, out)
	}
	if _, err := os.Stat(filepath.Join(data, "hx-webxd.db")); !os.IsNotExist(err) {
		t.Fatal("scan must not create the database")
	}
	if out, code = cli("app", "add", "--manifest", manifest); code != 0 || !strings.Contains(out, `registered hx-foo (HX-Foo) version "1.1"`) {
		t.Fatalf("add (%d): %s", code, out)
	}
	if out, code = cli("app", "list"); code != 0 || !strings.Contains(out, "hx-foo") || !strings.Contains(out, "manifest") {
		t.Fatalf("list (%d): %s", code, out)
	}
	if out, code = cli("app", "update", "hx-foo"); code == 0 || !strings.Contains(out, "no update source") {
		t.Fatalf("update without a source (%d): %s", code, out)
	}
	if out, code = cli("app", "trash", filepath.Join(home, "Apps/HX-Foo-1.1-x86_64.AppImage")); code == 0 {
		t.Fatalf("trashing the current build must fail: %s", out)
	}
	if out, code = cli("app", "trash", filepath.Join(home, "Apps/HX-Foo-1.0-x86_64.AppImage")); code != 0 || !strings.Contains(out, "trashed") {
		t.Fatalf("trash (%d): %s", code, out)
	}
	if out, code = cli("app", "remove", "hx-foo"); code != 0 {
		t.Fatalf("remove (%d): %s", code, out)
	}
	if out, _ = cli("app", "list"); strings.Contains(out, "hx-foo") {
		t.Fatalf("still listed after remove: %s", out)
	}
}
