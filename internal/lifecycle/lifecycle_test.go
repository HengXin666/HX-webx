package lifecycle

import (
	"errors"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/HengXin666/HX-webx/internal/event"
)

var update = flag.Bool("update", false, "rewrite golden files")

func TestStopMarker(t *testing.T) {
	p := Paths{StateDir: filepath.Join(t.TempDir(), "state")}
	if Stopped(p) {
		t.Fatal("stopped before quit")
	}
	if err := WriteStopMarker(p, "test"); err != nil {
		t.Fatal(err)
	}
	if !Stopped(p) {
		t.Fatal("marker not seen")
	}
	b, _ := os.ReadFile(p.StopMarker())
	if !strings.HasPrefix(string(b), "quit by test at ") {
		t.Fatalf("marker %q", b)
	}
	if err := ClearStopMarker(p); err != nil || Stopped(p) {
		t.Fatalf("clear: %v", err)
	}
	if err := ClearStopMarker(p); err != nil {
		t.Fatalf("clearing twice: %v", err)
	}
}

func TestSpoolDrainsOnceAndKeepsEventsWhenTheStoreFails(t *testing.T) {
	p := Paths{StateDir: t.TempDir()}
	if n, err := Drain(p, nil); n != 0 || err != nil {
		t.Fatalf("empty drain %d %v", n, err)
	}
	for _, typ := range []string{"lifecycle.upgrade_started", "lifecycle.rolled_back"} {
		if err := Record(p, "info", typ, "m", map[string]any{"to": "v2"}); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(p.Spool()+".x", nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if n, err := Drain(p, func(event.Event) error { return errors.New("read-only") }); n != 0 || err != nil {
		t.Fatalf("failed drain %d %v", n, err)
	}
	var got []event.Event
	n, err := Drain(p, func(e event.Event) error { got = append(got, e); return nil })
	if err != nil || n != 2 || got[1].Type != "lifecycle.rolled_back" || !strings.Contains(string(got[0].Detail), `"to":"v2"`) {
		t.Fatalf("drain %d %v %+v", n, err, got)
	}
	if _, err := os.Stat(p.Spool()); !os.IsNotExist(err) {
		t.Fatal("spool left after drain")
	}
}

func TestUnitFilesGolden(t *testing.T) {
	files, err := RenderUnits(UnitParams{Root: "/home/u/.local/lib/hx-webx", DataDir: "/home/u/.local/share/hx-webx"})
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	for _, f := range files {
		b.WriteString("### " + f.Name + "\n")
		b.Write(f.Content)
	}
	golden := filepath.Join("testdata", "units.golden")
	if *update {
		if err := os.WriteFile(golden, []byte(b.String()), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatal(err)
	}
	if b.String() != string(want) {
		t.Fatalf("unit files differ from %s; rerun with -update and review the diff", golden)
	}
	if _, err := RenderUnits(UnitParams{Root: "relative", DataDir: "/d"}); err == nil {
		t.Fatal("relative root accepted")
	}
}

func TestWriteUnitsOnlyRewritesChanges(t *testing.T) {
	dir := t.TempDir()
	files, _ := RenderUnits(UnitParams{Root: "/r", DataDir: "/d"})
	if changed, err := WriteUnits(dir, files); err != nil || len(changed) != len(files) {
		t.Fatalf("first write %v %v", changed, err)
	}
	if changed, err := WriteUnits(dir, files); err != nil || len(changed) != 0 {
		t.Fatalf("second write %v %v", changed, err)
	}
}
