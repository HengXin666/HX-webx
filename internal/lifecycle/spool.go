package lifecycle

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
)

// Record appends one lifecycle event to the spool. The upgrader and safe mode cannot write the database
// (the running daemon holds it, or it is read-only), so the next daemon that owns a writable store ingests the spool
func Record(p Paths, level, typ, msg string, detail map[string]any) error {
	if err := os.MkdirAll(p.StateDir, 0o700); err != nil {
		return err
	}
	line := map[string]any{"at": time.Now().UnixMilli(), "level": level, "type": typ, "message": msg}
	if len(detail) > 0 {
		line["detail"] = detail
	}
	b, err := json.Marshal(line)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(p.Spool(), os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.Write(append(b, '\n'))
	return err
}

// Drain hands every spooled event to fn and removes the spool once all were taken. A line that does not parse is dropped;
// when fn fails the spool is put back whole, so an event is stored at least once
func Drain(p Paths, fn func(event.Event) error) (int, error) {
	claimed := fmt.Sprintf("%s.ingest-%d", p.Spool(), os.Getpid())
	if err := os.Rename(p.Spool(), claimed); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil
		}
		return 0, err
	}
	f, err := os.Open(claimed)
	if err != nil {
		return 0, err
	}
	var events []event.Event
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if e, err := event.Parse(sc.Bytes()); err == nil {
			events = append(events, e)
		}
	}
	f.Close()
	for i, e := range events {
		if err := fn(e); err != nil {
			return i, putBack(p, claimed)
		}
	}
	return len(events), os.Remove(claimed)
}

// putBack appends whatever was written to the spool meanwhile onto the claimed copy and restores it
func putBack(p Paths, claimed string) error {
	if more, err := os.ReadFile(p.Spool()); err == nil {
		f, err := os.OpenFile(claimed, os.O_WRONLY|os.O_APPEND, 0o600)
		if err != nil {
			return err
		}
		_, err = f.Write(more)
		f.Close()
		if err != nil {
			return err
		}
	}
	return os.Rename(claimed, p.Spool())
}
