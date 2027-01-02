package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
)

// Managed is the app manager's row for one registered app; Manifest is hxapp.json as hxapp.Marshal wrote it
type Managed struct {
	ID       app.ID
	Manifest []byte
	// Source is manifest or discovered
	Source string
	// Version is the installed build's version, Previous the path of the build a rollback returns to
	Version  string
	Previous string
	// ETag and Release cache the last GitHub answer, so an unchanged release costs a 304
	ETag      string
	Release   []byte
	CheckedAt time.Time
}

// ErrNotFound answers a lookup of an id that is not registered
var ErrNotFound = errors.New("not registered")

// RegisterApp writes the launcher declaration and the manager's row in one transaction
func (s *Store) RegisterApp(ctx context.Context, a app.App, m Managed) error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := putApps(ctx, tx, Batch{Apps: []app.App{a}}); err != nil {
		return err
	}
	if err := putManaged(ctx, tx, m); err != nil {
		return err
	}
	return tx.Commit()
}

func putManaged(ctx context.Context, tx *sql.Tx, m Managed) error {
	_, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO app_manage (id, manifest, source, version, previous, etag, release, checked_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, m.ID, string(m.Manifest), m.Source, m.Version, m.Previous, m.ETag, string(m.Release),
		m.CheckedAt.UnixMilli(), time.Now().UnixMilli())
	if err != nil {
		return fmt.Errorf("write app manager record %s: %w", m.ID, err)
	}
	return nil
}

// PutManaged replaces the manager's row, such as after a check or an update
func (s *Store) PutManaged(ctx context.Context, m Managed) error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := putManaged(ctx, tx, m); err != nil {
		return err
	}
	return tx.Commit()
}

// ManagedApps lists the manager's rows by id
func (s *Store) ManagedApps(ctx context.Context) ([]Managed, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, manifest, source, version, previous, etag, release, checked_at FROM app_manage ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Managed
	for rows.Next() {
		var m Managed
		var manifest, release string
		var checked int64
		if err := rows.Scan(&m.ID, &manifest, &m.Source, &m.Version, &m.Previous, &m.ETag, &release, &checked); err != nil {
			return nil, err
		}
		m.Manifest, m.CheckedAt = []byte(manifest), time.UnixMilli(checked)
		if release != "" {
			m.Release = []byte(release)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// UnregisterApp drops the declaration, the manager's row and the supervisor's record; files on disk are not touched.
// It is the only way an app leaves the store: DELETE /api/apps/{id} and `hx-webxd app remove` both end here
func (s *Store) UnregisterApp(ctx context.Context, id app.ID) error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.ExecContext(ctx, `DELETE FROM apps WHERE id = ?`, id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return fmt.Errorf("app %s: %w", id, ErrNotFound)
	}
	for _, q := range []string{`DELETE FROM app_manage WHERE id = ?`, `DELETE FROM unit_state WHERE kind = 'app' AND key = ?`} {
		if _, err := tx.ExecContext(ctx, q, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}
