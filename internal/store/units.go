package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
)

// UnitState is one managed entry's intent and breaker, the breaker kept as the supervisor's JSON
type UnitState struct {
	Kind    string
	Key     string
	Intent  string
	Unit    string
	Breaker json.RawMessage
}

func (s *Store) UnitStates(ctx context.Context, kind string) ([]UnitState, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT kind, key, intent, unit, breaker FROM unit_state WHERE kind = ? ORDER BY key`, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []UnitState
	for rows.Next() {
		var u UnitState
		var b string
		if err := rows.Scan(&u.Kind, &u.Key, &u.Intent, &u.Unit, &b); err != nil {
			return nil, err
		}
		u.Breaker = json.RawMessage(b)
		out = append(out, u)
	}
	return out, rows.Err()
}

func (s *Store) PutUnitState(ctx context.Context, u UnitState) error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	_, err := s.db.ExecContext(ctx, `INSERT OR REPLACE INTO unit_state (kind, key, intent, unit, breaker, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
		u.Kind, u.Key, u.Intent, u.Unit, string(u.Breaker), time.Now().UnixMilli())
	return err
}

// AppendEvent stores one event the daemon raised
func (s *Store) AppendEvent(ctx context.Context, e event.Event) error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO events (at, level, type, service, group_name, message, detail) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		e.At.UnixMilli(), e.Level, e.Type, e.Service, e.Group, e.Message, nullRaw(e.Detail))
	return err
}

// Events lists the newest events first, at most limit
func (s *Store) Events(ctx context.Context, limit int) ([]event.Event, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT at, level, type, service, group_name, message, detail FROM events ORDER BY at DESC, id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []event.Event
	for rows.Next() {
		var e event.Event
		var at int64
		var detail *string
		if err := rows.Scan(&at, &e.Level, &e.Type, &e.Service, &e.Group, &e.Message, &detail); err != nil {
			return nil, err
		}
		e.At = time.UnixMilli(at)
		if detail != nil {
			e.Detail = json.RawMessage(*detail)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
