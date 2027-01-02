package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/service"
)

func (s *Store) writable() error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	return nil
}

// DeleteService removes the service and its group memberships, returning the groups it left; groups themselves stay
func (s *Store) DeleteService(ctx context.Context, name service.Name) (bool, []string, error) {
	if err := s.writable(); err != nil {
		return false, nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, nil, err
	}
	defer func() { _ = tx.Rollback() }()
	r, err := tx.ExecContext(ctx, `DELETE FROM services WHERE name = ?`, name)
	if err != nil {
		return false, nil, err
	}
	n, _ := r.RowsAffected()
	rows, err := tx.QueryContext(ctx, `SELECT group_name FROM group_members WHERE service = ? ORDER BY group_name`, name)
	if err != nil {
		return false, nil, err
	}
	var groups []string
	for rows.Next() {
		var g string
		if err := rows.Scan(&g); err != nil {
			rows.Close()
			return false, nil, err
		}
		groups = append(groups, g)
	}
	rows.Close()
	if _, err := tx.ExecContext(ctx, `DELETE FROM group_members WHERE service = ?`, name); err != nil {
		return false, nil, err
	}
	return n > 0, groups, tx.Commit()
}

func (s *Store) deleteOne(ctx context.Context, query string, key any) (bool, error) {
	if err := s.writable(); err != nil {
		return false, err
	}
	r, err := s.db.ExecContext(ctx, query, key)
	if err != nil {
		return false, err
	}
	n, _ := r.RowsAffected()
	return n > 0, nil
}

func (s *Store) DeleteGroup(ctx context.Context, name service.Name) (bool, error) {
	return s.deleteOne(ctx, `DELETE FROM groups WHERE name = ?`, name)
}

func (s *Store) DeleteApp(ctx context.Context, id string) (bool, error) {
	return s.deleteOne(ctx, `DELETE FROM apps WHERE id = ?`, id)
}

func (s *Store) DeleteCredential(ctx context.Context, name string) (bool, error) {
	return s.deleteOne(ctx, `DELETE FROM credentials WHERE service = ?`, name)
}

// StoredEvent is an event with its row id, which orders events and names them on the wire
type StoredEvent struct {
	ID int64
	event.Event
}

// EventQuery filters events; zero fields do not filter
type EventQuery struct {
	Limit   int
	Level   string
	Service string
	Since   time.Time
	Until   time.Time
	// Notifiable keeps warnings and errors, minus delivery bookkeeping and per-step deploy lines
	Notifiable bool
}

const notifiableSQL = `level IN ('warn', 'error') AND type NOT LIKE 'notify.%' AND type != 'deploy.step'`

func (q EventQuery) where() (string, []any) {
	var conds []string
	var args []any
	if q.Level != "" {
		conds, args = append(conds, "level = ?"), append(args, q.Level)
	}
	if q.Service != "" {
		conds, args = append(conds, "service = ?"), append(args, q.Service)
	}
	if !q.Since.IsZero() {
		conds, args = append(conds, "at > ?"), append(args, q.Since.UnixMilli())
	}
	if !q.Until.IsZero() {
		conds, args = append(conds, "at < ?"), append(args, q.Until.UnixMilli())
	}
	if q.Notifiable {
		conds = append(conds, notifiableSQL)
	}
	if len(conds) == 0 {
		return "", nil
	}
	return " WHERE " + strings.Join(conds, " AND "), args
}

// QueryEvents lists matching events, newest first
func (s *Store) QueryEvents(ctx context.Context, q EventQuery) ([]StoredEvent, error) {
	where, args := q.where()
	rows, err := s.db.QueryContext(ctx, `SELECT id, at, level, type, service, group_name, message, detail FROM events`+where+
		` ORDER BY at DESC, id DESC LIMIT ?`, append(args, q.Limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []StoredEvent
	for rows.Next() {
		var e StoredEvent
		var at int64
		var detail sql.NullString
		if err := rows.Scan(&e.ID, &at, &e.Level, &e.Type, &e.Service, &e.Group, &e.Message, &detail); err != nil {
			return nil, err
		}
		e.At = time.UnixMilli(at)
		if detail.Valid {
			e.Detail = json.RawMessage(detail.String)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// CountEvents counts matching events
func (s *Store) CountEvents(ctx context.Context, q EventQuery) (int, error) {
	where, args := q.where()
	var n int
	err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM events`+where, args...).Scan(&n)
	return n, err
}

// EventDays lists the local days that have events, newest first, and the bytes their text takes
func (s *Store) EventDays(ctx context.Context) ([]string, int64, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT date(at / 1000, 'unixepoch', 'localtime') AS d FROM events ORDER BY d DESC`)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var days []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			return nil, 0, err
		}
		days = append(days, d)
	}
	var size sql.NullInt64
	if err := s.db.QueryRowContext(ctx, `SELECT SUM(length(message) + COALESCE(length(detail), 0) + length(type) + 40) FROM events`).Scan(&size); err != nil {
		return nil, 0, err
	}
	return days, size.Int64, rows.Err()
}
