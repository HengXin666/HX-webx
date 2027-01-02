package units

import (
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var update = flag.Bool("update", false, "rewrite golden files")

func golden(t *testing.T, name, got string) {
	t.Helper()
	path := filepath.Join("testdata", name)
	if *update {
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(want) != got {
		t.Fatalf("%s differs; got:\n%s", name, got)
	}
}

const showSample = `Id=hx-svc-api.service
LoadState=loaded
ActiveState=active
SubState=running
Result=success
MainPID=4242
NRestarts=2
ExecMainStatus=0
MemoryCurrent=10485760
CPUUsageNSec=123000000
TasksCurrent=7
ActiveEnterTimestamp=@1798876800
Slice=hx-webx-svc.slice
Environment=PORT=3000 HX_WEBX_SPEC=abc123 "NAME=a b"
NeedDaemonReload=no

Id=hx-svc-gone.service
LoadState=not-found
ActiveState=inactive
SubState=dead
Result=success
MainPID=0
NRestarts=0
ExecMainStatus=0
MemoryCurrent=[not set]
CPUUsageNSec=18446744073709551615
TasksCurrent=[not set]
ActiveEnterTimestamp=
Slice=
Environment=
NeedDaemonReload=no

Id=hx-svc-loop.service
LoadState=loaded
ActiveState=activating
SubState=auto-restart
Result=exit-code
MainPID=0
NRestarts=4
ExecMainStatus=1
`

func TestParseShow(t *testing.T) {
	got := ParseShow(showSample)
	if len(got) != 3 {
		t.Fatalf("got %d blocks", len(got))
	}
	api, gone, loop := got[0], got[1], got[2]
	if !api.Loaded || api.Active != Active || api.MainPID != 4242 || api.NRestarts != 2 || *api.MemoryBytes != 10485760 ||
		*api.Tasks != 7 || api.Since.Unix() != 1798876800 || api.SpecHash != "abc123" || api.Slice != SliceServices {
		t.Fatalf("api = %+v", api)
	}
	if gone.Loaded || gone.Running() || gone.MemoryBytes != nil || gone.CPUNanos != nil || !gone.Since.IsZero() {
		t.Fatalf("gone = %+v", gone)
	}
	if loop.Exits() != 5 || api.Exits() != 2 {
		t.Fatalf("exits loop %d api %d", loop.Exits(), api.Exits())
	}
}

func sample() Transient {
	return Transient{
		Unit: "hx-svc-api.service", Slice: SliceServices, Description: "HX-webx service api",
		Exec: []string{"/bin/bash", "-lc", "exec ./serve"}, PreExec: []string{"/bin/bash", "-lc", `make "x" && echo $HOME 100%`},
		Workdir: "/srv/api", Env: map[string]string{"PORT": "3000", "A": "1"},
		Backoff:      Backoff{Policy: RestartOnFailure, Delay: 2 * time.Second, Steps: 3, MaxDelay: 30 * time.Second, LimitInterval: 2 * time.Minute, LimitBurst: 6},
		TimeoutStart: 10 * time.Minute, TimeoutStop: 1500 * time.Millisecond, RemainAfterExit: true,
	}
}

func TestTransientArgsDropBackoffStepsOnOldManagers(t *testing.T) {
	golden(t, "transient-v257.golden", strings.Join(sample().Args(257), "\n")+"\n")
	golden(t, "transient-v252.golden", strings.Join(sample().Args(252), "\n")+"\n")
	if sample().Hash() != sample().Hash() {
		t.Fatal("hash is not stable")
	}
	changed := sample()
	changed.Env["A"] = "2"
	if changed.Hash() == sample().Hash() {
		t.Fatal("hash ignores env")
	}
}

func TestSliceFiles(t *testing.T) {
	var all strings.Builder
	for _, s := range DefaultSlices {
		all.WriteString("== " + s.Name + "\n")
		all.Write(s.File())
	}
	golden(t, "slices.golden", all.String())

	dir := t.TempDir()
	wrote, err := WriteSlices(dir, DefaultSlices)
	if err != nil || len(wrote) != 3 {
		t.Fatalf("first write = %v %v", wrote, err)
	}
	if wrote, err = WriteSlices(dir, DefaultSlices); err != nil || len(wrote) != 0 {
		t.Fatalf("unchanged files were rewritten: %v %v", wrote, err)
	}
}

func TestParseList(t *testing.T) {
	got := parseList("hx-app-foo.service loaded active running HX-webx app Foo\nhx-tokeid.service loaded failed failed HX Tokei\n\n")
	if len(got) != 2 || got[0].Unit != "hx-app-foo.service" || got[0].Active != Active || got[1].Active != Failed {
		t.Fatalf("parseList = %+v", got)
	}
}
