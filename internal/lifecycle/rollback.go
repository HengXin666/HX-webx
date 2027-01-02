package lifecycle

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"time"
)

// fail rolls an upgrade back and returns why it failed
func (u *Upgrader) fail(ctx context.Context, rec UpgradeRecord, reason string) error {
	u.step("error", "lifecycle.upgrade_failed", rec.To+" failed: "+reason+"; rolling back to "+rec.From, map[string]any{"from": rec.From, "to": rec.To})
	if err := u.rollback(ctx, rec, reason, true); err != nil {
		return fmt.Errorf("upgrade failed (%s) and rollback failed: %w", reason, err)
	}
	return fmt.Errorf("upgrade to %s failed and was rolled back to %s: %s", rec.To, rec.From, reason)
}

// Rollback switches current back to previous. restoreDB puts back the pre-upgrade snapshot when the failed version migrated
// the database; without it an older binary meets a newer schema and runs read-only
func (u *Upgrader) Rollback(ctx context.Context, restoreDB bool) error {
	u.defaults()
	unlock, err := lockUpgrades(u.Paths)
	if err != nil {
		return err
	}
	defer unlock()
	cur, prev := linkVersion(u.Paths.Current()), linkVersion(u.Paths.Previous())
	if prev == "" {
		return errors.New("no previous version to roll back to")
	}
	rec, ok, err := readRecord(u.Paths)
	if err != nil {
		return err
	}
	if !ok || rec.To != cur || rec.From != prev {
		if restoreDB {
			return fmt.Errorf("no upgrade record for %s -> %s, so no snapshot to restore", prev, cur)
		}
		rec = UpgradeRecord{From: prev, To: cur}
	}
	u.step("warn", "lifecycle.rollback_started", fmt.Sprintf("manual rollback %s -> %s", cur, prev), map[string]any{"from": cur, "to": prev})
	return u.rollback(ctx, rec, "manual rollback", restoreDB)
}

// Recover is the recover unit's entry: the daemon gave up restarting. Inside the window after a switch the upgrade is blamed
// and undone; otherwise nothing happens and safe mode takes over. It reports whether it rolled back
func (u *Upgrader) Recover(ctx context.Context, window time.Duration) (bool, error) {
	u.defaults()
	rec, ok, err := readRecord(u.Paths)
	if err != nil || !ok {
		return false, err
	}
	if rec.Phase == PhaseRolledBack || linkVersion(u.Paths.Current()) != rec.To || u.Now().Sub(rec.switched()) > window {
		return false, nil
	}
	unlock, err := lockUpgrades(u.Paths)
	if err != nil {
		return false, err
	}
	defer unlock()
	reason := fmt.Sprintf("hx-webxd.service gave up restarting %s after the upgrade", time.Since(rec.switched()).Round(time.Second))
	u.step("error", "lifecycle.upgrade_failed", rec.To+" crash-looped: "+reason+"; rolling back to "+rec.From, map[string]any{"from": rec.From, "to": rec.To})
	if err := u.rollback(ctx, rec, reason, true); err != nil {
		return false, err
	}
	return true, nil
}

// rollback swaps current and previous and restarts only the daemon; the socket keeps the listeners, so clients wait.
// When the failed version changed the schema, the old daemon restores the snapshot itself before opening the store
func (u *Upgrader) rollback(ctx context.Context, rec UpgradeRecord, reason string, restoreDB bool) error {
	if err := setLink(u.Paths.Current(), filepath.Join("versions", rec.From)); err != nil {
		return err
	}
	if err := setLink(u.Paths.Previous(), filepath.Join("versions", rec.To)); err != nil {
		return err
	}
	u.step("warn", "lifecycle.upgrade_step", "current points back at "+rec.From, nil)
	if restoreDB && rec.Snapshot != "" {
		if err := writePendingRestore(u.Paths, rec.Snapshot, rec.FromSchema); err != nil {
			return err
		}
	}
	before, _ := show(ctx, u.Ctl, UnitService)
	if err := u.restart(ctx); err != nil {
		return err
	}
	if err := u.waitReady(ctx, before.InvocationID, rec.From); err != nil {
		return err
	}
	rec.Phase, rec.Reason = PhaseRolledBack, reason
	if err := writeRecord(u.Paths, rec); err != nil {
		return err
	}
	u.step("error", "lifecycle.rolled_back", fmt.Sprintf("rolled back to %s (%s)", rec.From, reason), map[string]any{"from": rec.To, "to": rec.From})
	u.Notify(ctx, "HX-webx rolled back to "+rec.From, reason)
	return nil
}
