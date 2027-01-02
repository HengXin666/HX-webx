package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/service"
)

var ctx = context.Background()

func sample(name string) service.Service {
	return service.Service{Name: service.Name(name), Host: "127.0.0.1", Port: 8080, Protocol: service.HTTP, Source: service.SourceCLI,
		CreatedAt: time.UnixMilli(1), UpdatedAt: time.UnixMilli(2)}
}

func mustOpen(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func bumpVersion(t *testing.T, s *Store, v int) {
	t.Helper()
	if _, err := s.db.Exec(`INSERT INTO schema_version (version, applied_at) VALUES (?, 0)`, v); err != nil {
		t.Fatal(err)
	}
}

func TestNewerSchemaOpensReadOnlyAndKeepsData(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	if err := s.Apply(ctx, Batch{Services: []service.Service{sample("web")}}); err != nil {
		t.Fatal(err)
	}
	bumpVersion(t, s, LatestVersion()+1)
	s.Close()

	s = mustOpen(t, dir)
	defer s.Close()
	if s.ReadOnly == "" || s.Version() != LatestVersion()+1 {
		t.Fatalf("readOnly = %q, version = %d", s.ReadOnly, s.Version())
	}
	if err := s.Apply(ctx, Batch{Services: []service.Service{sample("other")}}); !errors.Is(err, ErrReadOnly) {
		t.Fatalf("write on newer schema: %v", err)
	}
	if _, err := s.db.Exec(`DELETE FROM services`); err == nil {
		t.Fatal("SQLite accepted a write on a read-only store")
	}
	got, err := s.Services(ctx)
	if err != nil || len(got) != 1 || got[0].Name != "web" {
		t.Fatalf("services = %v, %v", got, err)
	}
}

func TestMigratingAnExistingDatabaseSnapshotsItFirst(t *testing.T) {
	dir := t.TempDir()
	s := mustOpen(t, dir)
	if err := s.Apply(ctx, Batch{Services: []service.Service{sample("web")}}); err != nil {
		t.Fatal(err)
	}
	s.Close()

	saved := migrations
	t.Cleanup(func() { migrations = saved })
	migrations = append(append([]migration{}, saved...), migration{version: LatestVersion() + 1, sql: `ALTER TABLE services ADD COLUMN note TEXT`})
	for i := 0; i < snapshotsKept+1; i++ {
		s = mustOpen(t, dir)
		if s.Version() != LatestVersion() {
			t.Fatalf("version = %d", s.Version())
		}
		// Step back so the next open migrates again
		if _, err := s.db.Exec(`DELETE FROM schema_version WHERE version = ?`, LatestVersion()); err != nil {
			t.Fatal(err)
		}
		if _, err := s.db.Exec(`ALTER TABLE services DROP COLUMN note`); err != nil {
			t.Fatal(err)
		}
		s.Close()
		time.Sleep(2 * time.Millisecond)
	}
	snaps, _ := filepath.Glob(filepath.Join(snapshotDir(dir), "hx-webxd-*.db"))
	if len(snaps) != snapshotsKept {
		t.Fatalf("snapshots = %d, want %d", len(snaps), snapshotsKept)
	}
	snap, err := OpenReadOnly(ctx, snaps[0])
	if err != nil {
		t.Fatal(err)
	}
	defer snap.Close()
	if got, _ := snap.Services(ctx); len(got) != 1 || snap.Version() != LatestVersion()-1 {
		t.Fatalf("snapshot holds %d services at v%d", len(got), snap.Version())
	}
}

func TestCheckRehearsesPendingMigrationsWithoutTouchingTheDatabase(t *testing.T) {
	dir := t.TempDir()
	mustOpen(t, dir).Close()
	before, _ := os.ReadFile(DBPath(dir))

	saved := migrations
	t.Cleanup(func() { migrations = saved })
	migrations = append(append([]migration{}, saved...), migration{version: LatestVersion() + 1, sql: `CREATE TABLE later (x INTEGER)`})
	p, err := Check(ctx, dir)
	if err != nil || p.Pending != 1 || len(p.Problems) != 0 {
		t.Fatalf("preflight = %+v, %v", p, err)
	}
	migrations = append(migrations, migration{version: LatestVersion() + 1, sql: `CREATE TABLE later (x INTEGER)`})
	if p, _ := Check(ctx, dir); len(p.Problems) != 1 {
		t.Fatalf("a failing migration passed the rehearsal: %+v", p)
	}
	after, _ := os.ReadFile(DBPath(dir))
	if string(before) != string(after) {
		t.Fatal("check changed the database file")
	}
}

func TestOnlyOneProcessHoldsTheDataDir(t *testing.T) {
	dir := t.TempDir()
	first, err := Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Acquire(dir); !errors.Is(err, ErrLocked) {
		t.Fatalf("second lock: %v", err)
	}
	first.Release()
	again, err := Acquire(dir)
	if err != nil {
		t.Fatalf("lock after release: %v", err)
	}
	again.Release()
}
