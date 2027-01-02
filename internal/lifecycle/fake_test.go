package lifecycle

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/store"
)

// A fake binary is a text file of key=value lines: version=, check=fail, start=good|never|crash, migrate=yes
func fakeBinary(t *testing.T, dir string, lines ...string) (path, sum string) {
	t.Helper()
	path = filepath.Join(dir, fmt.Sprintf("bin-%d", time.Now().UnixNano()))
	body := strings.Join(lines, "\n") + "\n"
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	h := sha256.Sum256([]byte(body))
	return path, hex.EncodeToString(h[:])
}

func binaryProps(path string) map[string]string {
	b, _ := os.ReadFile(path)
	m := map[string]string{}
	for _, l := range strings.Split(string(b), "\n") {
		if k, v, ok := strings.Cut(l, "="); ok {
			m[k] = v
		}
	}
	return m
}

func fakeExec(_ context.Context, bin string, args ...string) (string, error) {
	p := binaryProps(bin)
	switch args[0] {
	case "version":
		return p["version"] + "\n", nil
	case "check":
		if p["check"] == "fail" {
			return "problem: rehearsal failed", errors.New("exit status 1")
		}
		return "ok", nil
	}
	return "", fmt.Errorf("fake binary: %v", args)
}

// fakeCtl plays systemd for the daemon's unit: what a start does depends on the binary current points at
type fakeCtl struct {
	mu     sync.Mutex
	p      Paths
	t      *testing.T
	inv    int
	state  UnitState
	behave string
	shows  int
	calls  []string
}

func (f *fakeCtl) Run(_ context.Context, args ...string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, strings.Join(args, " "))
	verb, units := args[0], unitsOf(args)
	for _, u := range units {
		if u != UnitService && u != UnitSocket {
			f.t.Errorf("touched unit %s", u)
		}
	}
	switch verb {
	case "show":
		f.shows++
		if f.behave == "crash" && f.state.Active == "active" && f.shows > 3 {
			f.inv++
			f.state = UnitState{Active: "activating", Sub: "auto-restart", NRestarts: f.state.NRestarts + 1, InvocationID: fmt.Sprint(f.inv)}
		}
		s := f.state
		return fmt.Sprintf("ActiveState=%s\nSubState=%s\nMainPID=%d\nNRestarts=%d\nInvocationID=%s\nStatusText=%s\n",
			s.Active, s.Sub, s.MainPID, s.NRestarts, s.InvocationID, s.StatusText), nil
	case "stop":
		if contains(units, UnitSocket) {
			f.t.Errorf("stopped the socket: %v", args)
		}
		f.state = UnitState{Active: "inactive", Sub: "dead", InvocationID: f.state.InvocationID}
	case "start", "restart":
		if contains(units, UnitService) {
			f.startService()
		}
	}
	return "", nil
}

func (f *fakeCtl) startService() {
	props := binaryProps(f.p.CurrentBinary())
	// Every real daemon does this under the data dir lock before opening the store
	if _, err := ApplyPendingRestore(context.Background(), f.p); err != nil {
		f.t.Fatal(err)
	}
	if props["migrate"] == "yes" {
		bumpSchema(f.t, f.p.DataDir)
	}
	f.inv++
	f.shows = 0
	f.behave = props["start"]
	switch f.behave {
	case "never":
		f.state = UnitState{Active: "activating", Sub: "start", MainPID: 1000 + f.inv, InvocationID: fmt.Sprint(f.inv)}
	default:
		f.state = UnitState{Active: "active", Sub: "running", MainPID: 1000 + f.inv, InvocationID: fmt.Sprint(f.inv), StatusText: ReadyStatus(props["version"], false)}
	}
}

func (f *fakeCtl) called(prefix string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

func unitsOf(args []string) []string {
	for i, a := range args {
		if a == "--" {
			return args[i+1:]
		}
	}
	return nil
}

func contains(s []string, v string) bool {
	for _, x := range s {
		if x == v {
			return true
		}
	}
	return false
}

// bumpSchema plays a newer binary migrating the database
func bumpSchema(t *testing.T, dataDir string) {
	t.Helper()
	st, err := store.Open(context.Background(), dataDir)
	if err != nil {
		t.Fatal(err)
	}
	st.Close()
	db, err := sql.Open("sqlite", "file:"+store.DBPath(dataDir))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(`INSERT OR IGNORE INTO schema_version(version, applied_at) VALUES (?, 0)`, store.LatestVersion()+1); err != nil {
		t.Fatal(err)
	}
}

// install lays out versions/<v> with current pointing at it, as install.sh does, and a database at the latest schema
func install(t *testing.T, v string, lines ...string) (Paths, *fakeCtl) {
	t.Helper()
	d := t.TempDir()
	p := Paths{Root: filepath.Join(d, "lib"), DataDir: filepath.Join(d, "data"), StateDir: filepath.Join(d, "state")}
	src, _ := fakeBinary(t, d, append([]string{"version=" + v, "start=good"}, lines...)...)
	if err := os.MkdirAll(p.Version(v), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(src, filepath.Join(p.Version(v), Binary)); err != nil {
		t.Fatal(err)
	}
	if err := setLink(p.Current(), filepath.Join("versions", v)); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(context.Background(), p.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	st.Close()
	f := &fakeCtl{p: p, t: t}
	f.startService()
	return p, f
}

func upgrader(p Paths, f *fakeCtl) *Upgrader {
	return &Upgrader{Paths: p, Ctl: f, Exec: fakeExec, ReadyTimeout: 300 * time.Millisecond, Probation: 100 * time.Millisecond, Poll: 5 * time.Millisecond,
		Notify: func(context.Context, string, string) {}}
}

func schema(t *testing.T, dataDir string) int {
	t.Helper()
	v, _, err := store.SchemaOf(context.Background(), dataDir)
	if err != nil {
		t.Fatal(err)
	}
	return v
}
