// Package store keeps the daemon's state in one SQLite database in the data dir;
// Why SQLite replaces the JSON files: .agents/notes/implemented/architecture/2027-01-02-go-daemon-sqlite-store.md
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

const (
	DBFile      = "hx-webxd.db"
	busyTimeout = 5 * time.Second
)

// Store is open read-write unless ReadOnly says why not
type Store struct {
	db      *sql.DB
	path    string
	version int
	// ReadOnly is set when the database was written by a newer binary; writes are refused by SQLite itself
	ReadOnly string
}

// DBPath is where a data dir keeps its database
func DBPath(dataDir string) string { return filepath.Join(dataDir, DBFile) }

// Open creates or upgrades the database. A schema newer than this binary opens read-only instead of failing
func Open(ctx context.Context, dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	s, err := open(ctx, DBPath(dataDir), false)
	if err != nil {
		return nil, err
	}
	if err := s.init(ctx, dataDir); err != nil {
		_ = s.db.Close()
		return nil, err
	}
	if err := os.Chmod(s.path, 0o600); err != nil {
		_ = s.db.Close()
		return nil, fmt.Errorf("secure database: %w", err)
	}
	return s, nil
}

// OpenReadOnly opens an existing database without creating, migrating or writing anything
func OpenReadOnly(ctx context.Context, path string) (*Store, error) {
	if _, err := os.Stat(path); err != nil {
		return nil, err
	}
	s, err := open(ctx, path, true)
	if err != nil {
		return nil, err
	}
	if s.version, err = schemaVersion(ctx, s.db); err != nil {
		_ = s.db.Close()
		return nil, err
	}
	s.ReadOnly = "opened read-only"
	return s, nil
}

func open(ctx context.Context, path string, readOnly bool) (*Store, error) {
	q := url.Values{}
	q.Add("_pragma", fmt.Sprintf("busy_timeout(%d)", busyTimeout.Milliseconds()))
	q.Add("_pragma", "foreign_keys(1)")
	if readOnly {
		q.Add("mode", "ro")
	}
	db, err := sql.Open("sqlite", "file:"+path+"?"+q.Encode())
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	// One connection: the daemon is the only writer, and a single conn keeps query_only and pragmas in force
	db.SetMaxOpenConns(1)
	db.SetConnMaxLifetime(0)
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open database: %w", err)
	}
	return &Store{db: db, path: path}, nil
}

func (s *Store) init(ctx context.Context, dataDir string) error {
	var mode string
	if err := s.db.QueryRowContext(ctx, `PRAGMA journal_mode = WAL`).Scan(&mode); err != nil {
		return fmt.Errorf("enable WAL: %w", err)
	}
	if mode != "wal" {
		return fmt.Errorf("journal mode is %q, want wal", mode)
	}
	if _, err := s.db.ExecContext(ctx, `PRAGMA synchronous = NORMAL`); err != nil {
		return err
	}
	if err := ensureVersionTable(ctx, s.db); err != nil {
		return err
	}
	from, err := schemaVersion(ctx, s.db)
	if err != nil {
		return err
	}
	if from > LatestVersion() {
		s.version = from
		s.ReadOnly = fmt.Sprintf("database schema is v%d, this binary knows up to v%d; running read-only", from, LatestVersion())
		_, err := s.db.ExecContext(ctx, `PRAGMA query_only = ON`)
		return err
	}
	if err := migrate(ctx, s.db, dataDir, from); err != nil {
		return err
	}
	s.version = LatestVersion()
	return nil
}

// Version is the schema version the database is at
func (s *Store) Version() int { return s.version }

func (s *Store) Path() string { return s.path }

// ErrReadOnly answers a write against a read-only store
var ErrReadOnly = errors.New("store is read-only")

// Close checkpoints the WAL into the main file
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	if s.ReadOnly == "" {
		_, _ = s.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	}
	return s.db.Close()
}

// QuickCheck runs SQLite's integrity check and returns "ok" on a healthy file
func (s *Store) QuickCheck(ctx context.Context) (string, error) {
	var res string
	err := s.db.QueryRowContext(ctx, `PRAGMA quick_check`).Scan(&res)
	return res, err
}

// Ping answers once the single connection is free; the watchdog uses it to tell a hung store from a busy one
func (s *Store) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }
