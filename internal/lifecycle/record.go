package lifecycle

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"syscall"
	"time"
)

// Phases of an upgrade record
const (
	PhaseSwitched   = "switched"
	PhaseCommitted  = "committed"
	PhaseRolledBack = "rolled_back"
)

const recordSchema = 1

// UpgradeRecord is upgrade.json: the last upgrade, what it replaced and how to undo it
type UpgradeRecord struct {
	Schema     int    `json:"schema"`
	From       string `json:"from"`
	To         string `json:"to"`
	FromSchema int    `json:"fromSchema"`
	// Snapshot is the database copied before the switch; empty when there was no database
	Snapshot    string `json:"snapshot,omitempty"`
	Phase       string `json:"phase"`
	SwitchedAt  int64  `json:"switchedAt"`
	CommittedAt int64  `json:"committedAt,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

func (r UpgradeRecord) switched() time.Time { return time.UnixMilli(r.SwitchedAt) }

func readRecord(p Paths) (UpgradeRecord, bool, error) {
	b, err := os.ReadFile(p.UpgradeRecord())
	if errors.Is(err, os.ErrNotExist) {
		return UpgradeRecord{}, false, nil
	}
	if err != nil {
		return UpgradeRecord{}, false, err
	}
	var r UpgradeRecord
	if err := json.Unmarshal(b, &r); err != nil {
		return UpgradeRecord{}, false, fmt.Errorf("%s: %w", p.UpgradeRecord(), err)
	}
	if r.Schema > recordSchema {
		return UpgradeRecord{}, false, fmt.Errorf("%s has schema %d, this binary knows %d", p.UpgradeRecord(), r.Schema, recordSchema)
	}
	return r, true, nil
}

func writeRecord(p Paths, r UpgradeRecord) error {
	r.Schema = recordSchema
	b, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(p.StateDir, 0o700); err != nil {
		return err
	}
	tmp := p.UpgradeRecord() + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p.UpgradeRecord())
}

// lockUpgrades keeps one upgrade, rollback or recovery at a time
func lockUpgrades(p Paths) (func(), error) {
	if err := os.MkdirAll(p.StateDir, 0o700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(p.lockFile(), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, errors.New("another upgrade or rollback is running")
	}
	return func() { f.Close() }, nil
}

// setLink points link at target by renaming a fresh symlink over it, so readers see the old or the new link, never none
func setLink(link, target string) error {
	tmp := fmt.Sprintf("%s.tmp-%d", link, os.Getpid())
	_ = os.Remove(tmp)
	if err := os.Symlink(target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, link); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}
