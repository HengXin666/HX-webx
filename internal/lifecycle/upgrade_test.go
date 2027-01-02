package lifecycle

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
)

func writeSum(t *testing.T, bin, sum string) {
	t.Helper()
	if err := os.WriteFile(bin+".sha256", []byte(sum+"  hx-webxd\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func spooled(t *testing.T, p Paths) []string {
	t.Helper()
	var types []string
	if _, err := Drain(p, func(e event.Event) error { types = append(types, e.Type); return nil }); err != nil {
		t.Fatal(err)
	}
	return types
}

func TestUpgradeGood(t *testing.T) {
	p, f := install(t, "v1")
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=good")
	writeSum(t, bin, sum)
	if err := upgrader(p, f).Upgrade(context.Background(), bin, ""); err != nil {
		t.Fatal(err)
	}
	if linkVersion(p.Current()) != "v2" || linkVersion(p.Previous()) != "v1" {
		t.Fatalf("current %s previous %s", linkVersion(p.Current()), linkVersion(p.Previous()))
	}
	rec, _, _ := readRecord(p)
	if rec.Phase != PhaseCommitted || rec.Snapshot == "" {
		t.Fatalf("record %+v", rec)
	}
	if _, err := os.Stat(rec.Snapshot); err != nil {
		t.Fatal(err)
	}
	if f.called("restart --no-block -- "+UnitService) != 1 || f.called("stop") != 0 {
		t.Fatalf("calls %v", f.calls)
	}
	if got := strings.Join(spooled(t, p), ","); !strings.Contains(got, "lifecycle.upgraded") {
		t.Fatalf("events %s", got)
	}
	// A third version prunes v1, leaving current and previous
	bin3, sum3 := fakeBinary(t, t.TempDir(), "version=v3", "start=good")
	if err := upgrader(p, f).Upgrade(context.Background(), bin3, sum3); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(p.Versions())
	if len(entries) != 2 || linkVersion(p.Previous()) != "v2" {
		t.Fatalf("versions %v", entries)
	}
}

func TestUpgradeBadChecksumChangesNothing(t *testing.T) {
	p, f := install(t, "v1")
	bin, _ := fakeBinary(t, t.TempDir(), "version=v2", "start=good")
	err := upgrader(p, f).Upgrade(context.Background(), bin, strings.Repeat("0", 64))
	if err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("err = %v", err)
	}
	assertUntouched(t, p, f)
	// No sidecar and no --sha256 is refused too
	if err := upgrader(p, f).Upgrade(context.Background(), bin, ""); err == nil {
		t.Fatal("unverified upgrade accepted")
	}
	assertUntouched(t, p, f)
}

func TestUpgradeFailingCheckChangesNothing(t *testing.T) {
	p, f := install(t, "v1")
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=good", "check=fail")
	if err := upgrader(p, f).Upgrade(context.Background(), bin, sum); err == nil || !strings.Contains(err.Error(), "preflight") {
		t.Fatalf("err = %v", err)
	}
	assertUntouched(t, p, f)
}

func assertUntouched(t *testing.T, p Paths, f *fakeCtl) {
	t.Helper()
	if linkVersion(p.Current()) != "v1" || linkVersion(p.Previous()) != "" {
		t.Fatalf("links moved: %s %s", linkVersion(p.Current()), linkVersion(p.Previous()))
	}
	if _, err := os.Stat(p.Version("v2")); !os.IsNotExist(err) {
		t.Fatalf("v2 installed: %v", err)
	}
	entries, _ := os.ReadDir(p.Versions())
	if len(entries) != 1 {
		t.Fatalf("staging left behind: %v", entries)
	}
	if f.called("restart") != 0 || f.called("start") != 0 {
		t.Fatalf("calls %v", f.calls)
	}
}

func TestUpgradeNeverReadyRollsBack(t *testing.T) {
	p, f := install(t, "v1")
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=never")
	err := upgrader(p, f).Upgrade(context.Background(), bin, sum)
	if err == nil || !strings.Contains(err.Error(), "rolled back to v1") {
		t.Fatalf("err = %v", err)
	}
	if linkVersion(p.Current()) != "v1" || linkVersion(p.Previous()) != "v2" {
		t.Fatalf("current %s previous %s", linkVersion(p.Current()), linkVersion(p.Previous()))
	}
	if f.state.StatusText != ReadyStatus("v1", false) {
		t.Fatalf("not back on v1: %+v", f.state)
	}
	rec, _, _ := readRecord(p)
	if rec.Phase != PhaseRolledBack {
		t.Fatalf("record %+v", rec)
	}
	types := strings.Join(spooled(t, p), ",")
	for _, want := range []string{"lifecycle.upgrade_failed", "lifecycle.rolled_back"} {
		if !strings.Contains(types, want) {
			t.Fatalf("events %s lack %s", types, want)
		}
	}
}

func TestUpgradeCrashLoopRollsBackAndRestoresDB(t *testing.T) {
	p, f := install(t, "v1")
	before := schema(t, p.DataDir)
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=crash", "migrate=yes")
	err := upgrader(p, f).Upgrade(context.Background(), bin, sum)
	if err == nil || !strings.Contains(err.Error(), "probation") {
		t.Fatalf("err = %v", err)
	}
	if linkVersion(p.Current()) != "v1" {
		t.Fatalf("current %s", linkVersion(p.Current()))
	}
	if got := schema(t, p.DataDir); got != before {
		t.Fatalf("schema %d, want the snapshot's %d", got, before)
	}
}

func TestRecoverRollsBackOnlyInsideTheWindow(t *testing.T) {
	p, f := install(t, "v1")
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=good", "migrate=yes")
	u := upgrader(p, f)
	if err := u.Upgrade(context.Background(), bin, sum); err != nil {
		t.Fatal(err)
	}
	migrated := schema(t, p.DataDir)
	// Outside the window the failure is not the upgrade's
	u.Now = func() time.Time { return time.Now().Add(RecoverWindow + time.Minute) }
	if rolled, err := u.Recover(context.Background(), RecoverWindow); rolled || err != nil {
		t.Fatalf("recover outside window: %v %v", rolled, err)
	}
	u.Now = time.Now
	if rolled, err := u.Recover(context.Background(), RecoverWindow); !rolled || err != nil {
		t.Fatalf("recover: %v %v", rolled, err)
	}
	if linkVersion(p.Current()) != "v1" || schema(t, p.DataDir) == migrated {
		t.Fatalf("current %s schema %d", linkVersion(p.Current()), schema(t, p.DataDir))
	}
	// A second failure after the rollback is not blamed on the upgrade again
	if rolled, _ := u.Recover(context.Background(), RecoverWindow); rolled {
		t.Fatal("rolled back twice")
	}
}

func TestManualRollbackSwapsAndKeepsTheDB(t *testing.T) {
	p, f := install(t, "v1")
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=good", "migrate=yes")
	u := upgrader(p, f)
	if err := u.Upgrade(context.Background(), bin, sum); err != nil {
		t.Fatal(err)
	}
	migrated := schema(t, p.DataDir)
	if err := u.Rollback(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	if linkVersion(p.Current()) != "v1" || linkVersion(p.Previous()) != "v2" || schema(t, p.DataDir) != migrated {
		t.Fatalf("current %s previous %s", linkVersion(p.Current()), linkVersion(p.Previous()))
	}
	// Rolling back again returns to v2
	if err := u.Rollback(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	if linkVersion(p.Current()) != "v2" {
		t.Fatalf("current %s", linkVersion(p.Current()))
	}
}

func TestUpgradeRefusedWhileQuit(t *testing.T) {
	p, f := install(t, "v1")
	if err := WriteStopMarker(p, "test"); err != nil {
		t.Fatal(err)
	}
	bin, sum := fakeBinary(t, t.TempDir(), "version=v2", "start=good")
	if err := upgrader(p, f).Upgrade(context.Background(), bin, sum); err == nil {
		t.Fatal("upgrade while quit")
	}
}

func TestUpgradeFromArchiveInstallsBinaryAndWeb(t *testing.T) {
	p, f := install(t, "v1")
	d := t.TempDir()
	bin, _ := fakeBinary(t, d, "version=v2", "start=good")
	body, _ := os.ReadFile(bin)
	arc := filepath.Join(d, "hx-webxd_v2_linux_amd64.tar.gz")
	writeTarGz(t, arc, map[string]string{"hx-webxd": string(body), "web/index.html": "<html>"})
	sum := fileSHA(t, arc)
	if err := upgrader(p, f).Upgrade(context.Background(), arc, sum); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(p.Current(), "web", "index.html")); err != nil || string(b) != "<html>" {
		t.Fatalf("web not installed: %q %v", b, err)
	}
}

func TestUnpackRefusesEscapes(t *testing.T) {
	d := t.TempDir()
	arc := filepath.Join(d, "bad.tar.gz")
	writeTarGz(t, arc, map[string]string{"../evil": "x"})
	if err := unpack(arc, filepath.Join(d, "out")); err == nil {
		t.Fatal("escape accepted")
	}
}

func writeTarGz(t *testing.T, path string, files map[string]string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		tw.Write([]byte(body))
	}
	tw.Close()
	gz.Close()
}

func fileSHA(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
