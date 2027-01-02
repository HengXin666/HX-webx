package lifecycle

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/HengXin666/HX-webx/internal/store"
)

// pendingRestore asks the next daemon to put a snapshot back before it opens the store. The daemon does it under the
// data dir lock, so a socket-activated start can never open the database halfway through the restore
type pendingRestore struct {
	Schema     int    `json:"schema"`
	Snapshot   string `json:"snapshot"`
	FromSchema int    `json:"fromSchema"`
}

func (p Paths) pendingRestore() string { return filepath.Join(p.StateDir, "restore-pending.json") }

func writePendingRestore(p Paths, snapshot string, fromSchema int) error {
	b, err := json.Marshal(pendingRestore{Schema: 1, Snapshot: snapshot, FromSchema: fromSchema})
	if err != nil {
		return err
	}
	tmp := p.pendingRestore() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p.pendingRestore())
}

// ApplyPendingRestore runs in serve right after the data dir lock is taken. It restores the snapshot when the database is
// no longer at the schema it had before the upgrade, and reports whether it did
func ApplyPendingRestore(ctx context.Context, p Paths) (bool, error) {
	b, err := os.ReadFile(p.pendingRestore())
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var pr pendingRestore
	if err := json.Unmarshal(b, &pr); err != nil || pr.Schema != 1 || pr.Snapshot == "" {
		return false, fmt.Errorf("%s is not a restore request this binary reads", p.pendingRestore())
	}
	restored := false
	v, exists, err := store.SchemaOf(ctx, p.DataDir)
	if err != nil || !exists || v != pr.FromSchema {
		if err := store.RestoreSnapshot(p.DataDir, pr.Snapshot); err != nil {
			return false, fmt.Errorf("restore %s: %w", pr.Snapshot, err)
		}
		restored = true
		_ = Record(p, "warn", "lifecycle.db_restored", fmt.Sprintf("database restored from the pre-upgrade snapshot (schema v%d)", pr.FromSchema), map[string]any{"snapshot": pr.Snapshot})
	}
	return restored, os.Remove(p.pendingRestore())
}
