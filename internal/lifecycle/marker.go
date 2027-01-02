package lifecycle

import (
	"errors"
	"fmt"
	"os"
	"time"
)

// WriteStopMarker records that the user chose to quit the daemon; the units' ConditionPathExists=! keeps it down until Start clears it
func WriteStopMarker(p Paths, by string) error {
	if err := os.MkdirAll(p.StateDir, 0o700); err != nil {
		return err
	}
	body := fmt.Sprintf("quit by %s at %s\n", by, time.Now().UTC().Format(time.RFC3339))
	tmp := p.StopMarker() + ".tmp"
	if err := os.WriteFile(tmp, []byte(body), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p.StopMarker())
}

// ClearStopMarker removes the marker; a missing one is already clear
func ClearStopMarker(p Paths) error {
	if err := os.Remove(p.StopMarker()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Stopped reports whether the user quit the daemon
func Stopped(p Paths) bool {
	_, err := os.Stat(p.StopMarker())
	return err == nil
}
