package store

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// upgradeSnapshotPrefix keeps upgrade snapshots apart from migration snapshots, so a crash-looping migration cannot prune them
const upgradeSnapshotPrefix = "pre-upgrade-"

// SchemaOf reads the schema version of the data dir's database without writing; exists is false when there is none
func SchemaOf(ctx context.Context, dataDir string) (version int, exists bool, err error) {
	if _, err := os.Stat(DBPath(dataDir)); errors.Is(err, os.ErrNotExist) {
		return 0, false, nil
	}
	s, err := OpenReadOnly(ctx, DBPath(dataDir))
	if err != nil {
		return 0, true, err
	}
	defer s.Close()
	return s.Version(), true, nil
}

// SnapshotForUpgrade copies the live database with VACUUM INTO, which reads one consistent transaction while the daemon keeps writing.
// It returns "" and version 0 when there is no database yet; the newest three upgrade snapshots are kept
func SnapshotForUpgrade(ctx context.Context, dataDir, label string) (string, int, error) {
	if _, err := os.Stat(DBPath(dataDir)); errors.Is(err, os.ErrNotExist) {
		return "", 0, nil
	}
	s, err := OpenReadOnly(ctx, DBPath(dataDir))
	if err != nil {
		return "", 0, err
	}
	defer s.Close()
	dir := snapshotDir(dataDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", 0, err
	}
	path := filepath.Join(dir, fmt.Sprintf("%s%d-v%d-%s.db", upgradeSnapshotPrefix, time.Now().UnixMilli(), s.Version(), label))
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, path); err != nil {
		return "", 0, fmt.Errorf("snapshot before upgrade: %w", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return "", 0, err
	}
	names, err := filepath.Glob(filepath.Join(dir, upgradeSnapshotPrefix+"*.db"))
	if err != nil {
		return "", 0, err
	}
	sort.Sort(sort.Reverse(sort.StringSlice(names)))
	for i := snapshotsKept; i < len(names); i++ {
		_ = os.Remove(names[i])
	}
	return path, s.Version(), nil
}

// RestoreSnapshot puts a snapshot back as the live database. The caller holds the data dir lock, so no daemon has it open;
// the WAL and shared-memory files belong to the replaced database and go with it
func RestoreSnapshot(dataDir, snapshot string) error {
	src, err := os.Open(snapshot)
	if err != nil {
		return err
	}
	defer src.Close()
	tmp := DBPath(dataDir) + ".restore"
	dst, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		dst.Close()
		os.Remove(tmp)
		return err
	}
	if err := dst.Sync(); err != nil {
		dst.Close()
		os.Remove(tmp)
		return err
	}
	if err := dst.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := os.Remove(DBPath(dataDir) + suffix); err != nil && !errors.Is(err, os.ErrNotExist) {
			os.Remove(tmp)
			return err
		}
	}
	return os.Rename(tmp, DBPath(dataDir))
}
