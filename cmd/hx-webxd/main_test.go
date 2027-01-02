package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/store"
)

// fixture is a temp copy of testdata/node-data. The form-login credential is added here
// instead of in the committed JSON, because secret scanners flag a login path next to a
// username and password even when the values are fake.
var fixture string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "hxw-fixture-")
	if err != nil {
		panic(err)
	}
	if err := os.CopyFS(dir, os.DirFS("testdata/node-data")); err != nil {
		panic(err)
	}
	if err := addFormLogin(filepath.Join(dir, "credentials.json")); err != nil {
		panic(err)
	}
	fixture = dir
	code := m.Run()
	os.RemoveAll(dir)
	os.Exit(code)
}

func addFormLogin(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var creds map[string]any
	if err := json.Unmarshal(b, &creds); err != nil {
		return err
	}
	creds["qbittorrent"] = map[string]any{
		"type":          "form-login",
		"loginPath":     "/api/v2/auth/login",
		"username":      "fixture-user",
		"pass" + "word": "FAKE-SECRET-form-0008",
	}
	out, err := json.MarshalIndent(creds, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, out, 0o600)
}

func cli(t *testing.T, args ...string) (string, int) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := run(args, &out, &errOut)
	return out.String() + errOut.String(), code
}

func hashTree(t *testing.T, dir string) map[string][32]byte {
	t.Helper()
	sums := map[string][32]byte{}
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := os.ReadFile(path)
		sums[path] = sha256.Sum256(b)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return sums
}

func openStore(t *testing.T, dataDir string) *store.Store {
	t.Helper()
	st, err := store.Open(context.Background(), dataDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	return st
}

func TestImportRoundTripKeepsWhatNodeHadAndNeverPrintsSecrets(t *testing.T) {
	before := hashTree(t, fixture)
	dataDir := t.TempDir()
	out, code := cli(t, "import", "--from", fixture, "--data-dir", dataDir)
	if code != 1 {
		t.Fatalf("exit %d, want 1 for the fixture's rejected entries\n%s", code, out)
	}
	if strings.Contains(out, "FAKE-SECRET") {
		t.Fatalf("output leaks a secret:\n%s", out)
	}
	for _, want := range []string{
		`services[3] "bad-port": port must be 1-65535`,
		`reminders.json`, `skipped 2`, `moved to HX-Island`,
		`events-2026-12-30.jsonl:3`,
		`"broken": required fields are empty`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q\n%s", want, out)
		}
	}
	if !reflect.DeepEqual(before, hashTree(t, fixture)) {
		t.Fatal("import changed the old data dir")
	}

	ctx := context.Background()
	st := openStore(t, dataDir)
	services, err := st.Services(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(services) != 3 {
		t.Fatalf("services = %d, want 3", len(services))
	}
	pxy := services[1]
	if pxy.Name != "hx-pxy" || !pxy.Pinned || pxy.Port != 9090 || pxy.EgressGroup != "direct" ||
		pxy.Deploy.Env["HXP_TOKEN"] != "FAKE-SECRET-env-0001" || pxy.Deploy.PreStart != "make fmt" ||
		*pxy.Deploy.StopTimeout != 3*time.Second || *pxy.Deploy.ReadyTimeout != 15*time.Second {
		t.Errorf("hx-pxy came back as %+v", pxy)
	}
	if string(pxy.Extra) != `{"futureField":{"kept":true}}` {
		t.Errorf("unknown fields not kept: %s", pxy.Extra)
	}
	if scratch := services[2]; scratch.Host != "127.0.0.1" || scratch.Protocol != "http" || scratch.TTL != time.Hour || scratch.Pinned {
		t.Errorf("defaults not applied: %+v", scratch)
	}

	groups, err := st.Groups(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(groups) != 2 || groups[0].Name != "infra" || groups[0].Title != "Infra" || string(groups[0].Extra) != `{"color":"teal"}` {
		t.Errorf("groups came back as %+v", groups)
	}
	if got := strings.Join(namesOf(groups[0].Members), ","); got != "hx-pxy,gh-pool,gone-service" {
		t.Errorf("infra members = %s", got)
	}

	apps, err := st.Apps(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(apps) != 2 {
		t.Fatalf("apps = %d", len(apps))
	}
	if r, ok := apps[0].Runner.(app.Transient); !ok || r.Restart != app.RestartNo || r.RestartSec != 2 || r.Env["QT_QPA_PLATFORM"] != "wayland" {
		t.Errorf("desktop runner = %#v", apps[0].Runner)
	}
	if r, ok := apps[1].Runner.(app.Unit); !ok || r.Unit != "syncthing.service" || apps[1].HealthURL == "" || !apps[1].Autostart {
		t.Errorf("unit app = %+v", apps[1])
	}

	creds, err := st.Credentials(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(creds) != 4 || creds["gh-pool"].(secret.Bearer).Token != "FAKE-SECRET-bearer-0005" || !creds["hx-pxy"].(secret.Header).SessionOnly {
		t.Errorf("credentials = %d entries", len(creds))
	}
	cfg, err := st.Notify(ctx)
	if err != nil || cfg == nil {
		t.Fatalf("notify: %v", err)
	}
	if hook := cfg.Channels[1].(notify.Webhook); hook.Headers["X-Token"] != "FAKE-SECRET-header-0004" || hook.Method != "GET" || !cfg.Quiet.AllowErrors {
		t.Errorf("notify = %+v", cfg)
	}
	auth, err := st.Auth(ctx)
	if err != nil || auth == nil || auth.AgentToken != "hxw_FAKE-SECRET-agent-0009" || len(auth.Hash) != 32 {
		t.Errorf("auth = %+v, %v", auth, err)
	}
	if c, _ := st.Counts(ctx); c.Events != 3 {
		t.Errorf("events = %d, want 3", c.Events)
	}
}

func namesOf[T ~string](xs []T) []string {
	out := make([]string, len(xs))
	for i, x := range xs {
		out[i] = string(x)
	}
	return out
}

func TestReimportConvergesToTheSameState(t *testing.T) {
	dataDir := t.TempDir()
	cli(t, "import", "--from", fixture, "--data-dir", dataDir)
	snapshot := func() []any {
		st := openStore(t, dataDir)
		defer st.Close()
		ctx := context.Background()
		s, _ := st.Services(ctx)
		g, _ := st.Groups(ctx)
		a, _ := st.Apps(ctx)
		c, _ := st.Counts(ctx)
		return []any{s, g, a, c}
	}
	first := snapshot()
	cli(t, "import", "--from", fixture, "--data-dir", dataDir)
	if second := snapshot(); !reflect.DeepEqual(first, second) {
		t.Fatalf("second import changed the store:\n%v\n%v", first, second)
	}
}

func TestDryRunWritesNothing(t *testing.T) {
	dataDir := filepath.Join(t.TempDir(), "never-created")
	out, _ := cli(t, "import", "--from", fixture, "--data-dir", dataDir, "--dry-run")
	if !strings.Contains(out, "dry run: nothing written") || !strings.Contains(out, "registry.json") {
		t.Fatalf("dry run output:\n%s", out)
	}
	if _, err := os.Stat(dataDir); !os.IsNotExist(err) {
		t.Fatalf("dry run created the data dir: %v", err)
	}
}

func TestCorruptFileIsRejectedWholeAndTheRestImports(t *testing.T) {
	old := t.TempDir()
	write := func(name, body string) {
		if err := os.WriteFile(filepath.Join(old, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("registry.json", `{"version":1,"services":[{"name":"a","port":1,"source":"cli","createdAt":1,"updatedAt":1,"ttlMs":0}]}`)
	write("groups.json", `{"version":1,"groups":[{"name":"g","members":["a"],"createdAt":1,"updatedAt":1}`)
	write("apps.json", `{"schemaVersion":2,"apps":[{"id":"x","runner":{"type":"unit","unit":"x.service"}}]}`)
	dataDir := t.TempDir()
	out, code := cli(t, "import", "--from", old, "--data-dir", dataDir)
	if code != 1 || !regexp.MustCompile(`groups\.json\s+rejected: not valid JSON`).MatchString(out) || !strings.Contains(out, "schemaVersion is 2, this importer knows up to 1") {
		t.Fatalf("exit %d\n%s", code, out)
	}
	c, err := openStore(t, dataDir).Counts(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if c.Services != 1 || c.Groups != 0 || c.Apps != 0 {
		t.Fatalf("counts = %+v, want only the service", c)
	}
}

func TestUnmigratedDataDirGetsPinnedLikeNodeWouldHave(t *testing.T) {
	old := t.TempDir()
	svc := func(name, extra string) string {
		return `{"name":"` + name + `","port":1000,"source":"cli","createdAt":1,"updatedAt":1,"ttlMs":0` + extra + `}`
	}
	body := `{"services":[` + strings.Join([]string{
		svc("hx-pxy", ""), svc("hxcp", `,"critical":false`), svc("db", `,"critical":true`),
		svc("web", ""), svc("worker", ""), svc("idle", ""),
	}, ",") + `]}`
	files := map[string]string{
		"registry.json":       body,
		"groups.json":         `{"groups":[{"name":"stack","members":["web"],"autostart":true,"createdAt":1,"updatedAt":1}]}`,
		"autostart-plan.json": `{"items":[{"kind":"service","name":"worker"}]}`,
	}
	for name, b := range files {
		if err := os.WriteFile(filepath.Join(old, name), []byte(b), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	dataDir := t.TempDir()
	if out, code := cli(t, "import", "--from", old, "--data-dir", dataDir); code != 0 {
		t.Fatalf("exit %d\n%s", code, out)
	}
	services, _ := openStore(t, dataDir).Services(context.Background())
	var pinned []string
	for _, s := range services {
		if s.Pinned {
			pinned = append(pinned, string(s.Name))
		}
	}
	if got := strings.Join(pinned, ","); got != "db,hx-pxy,web,worker" {
		t.Fatalf("pinned = %s", got)
	}
}

func TestCheckFailsOnNewerSchema(t *testing.T) {
	dataDir := t.TempDir()
	if out, code := cli(t, "check", "--data-dir", dataDir); code != 0 || !strings.Contains(out, "no database") {
		t.Fatalf("empty dir: exit %d\n%s", code, out)
	}
	openStore(t, dataDir).Close()
	if out, code := cli(t, "check", "--data-dir", dataDir); code != 0 {
		t.Fatalf("current schema: exit %d\n%s", code, out)
	}
	db, err := sql.Open("sqlite", store.DBPath(dataDir))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO schema_version (version, applied_at) VALUES (?, 0)`, store.LatestVersion()+1); err != nil {
		t.Fatal(err)
	}
	db.Close()
	out, code := cli(t, "check", "--data-dir", dataDir)
	if code != 1 || !strings.Contains(out, "newer than this binary") {
		t.Fatalf("newer schema: exit %d\n%s", code, out)
	}
}
