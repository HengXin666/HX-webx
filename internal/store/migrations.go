package store

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// migration n turns schema n-1 into n; only add steps, a drop or rename waits for the release after the one that stops using it
type migration struct {
	version int
	sql     string
}

var migrations = []migration{{version: 1, sql: schemaV1}, {version: 2, sql: schemaV2}, {version: 3, sql: schemaV3}}

const schemaV1 = `
CREATE TABLE services (
	name TEXT PRIMARY KEY,
	host TEXT NOT NULL,
	port INTEGER NOT NULL CHECK (port BETWEEN 1 AND 65535),
	protocol TEXT NOT NULL CHECK (protocol IN ('http', 'https')),
	path TEXT NOT NULL DEFAULT '',
	health_path TEXT NOT NULL DEFAULT '',
	description TEXT NOT NULL DEFAULT '',
	workdir TEXT NOT NULL DEFAULT '',
	start_command TEXT NOT NULL DEFAULT '',
	icon TEXT NOT NULL DEFAULT '',
	egress_group TEXT NOT NULL DEFAULT '',
	source TEXT NOT NULL CHECK (source IN ('ai', 'manual', 'cli')),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	ttl_ms INTEGER NOT NULL DEFAULT 0 CHECK (ttl_ms >= 0),
	pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
	env TEXT,
	pre_start TEXT NOT NULL DEFAULT '',
	stop_timeout_ms INTEGER,
	ready_timeout_ms INTEGER,
	extra TEXT
) STRICT;

CREATE TABLE groups (
	name TEXT PRIMARY KEY,
	title TEXT NOT NULL DEFAULT '',
	description TEXT NOT NULL DEFAULT '',
	sort_order INTEGER NOT NULL DEFAULT 0,
	source TEXT NOT NULL CHECK (source IN ('ai', 'manual', 'cli')),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	extra TEXT
) STRICT;

CREATE TABLE group_members (
	group_name TEXT NOT NULL REFERENCES groups(name) ON DELETE CASCADE,
	position INTEGER NOT NULL,
	service TEXT NOT NULL,
	PRIMARY KEY (group_name, position),
	UNIQUE (group_name, service)
) STRICT;

CREATE TABLE apps (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	kind TEXT NOT NULL CHECK (kind IN ('service', 'desktop')),
	runner TEXT NOT NULL,
	desktop_id TEXT NOT NULL DEFAULT '',
	icon TEXT NOT NULL DEFAULT '',
	url TEXT NOT NULL DEFAULT '',
	health_url TEXT NOT NULL DEFAULT '',
	pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
	autostart INTEGER NOT NULL DEFAULT 0 CHECK (autostart IN (0, 1)),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	extra TEXT
) STRICT;

CREATE TABLE notify_config (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	body TEXT NOT NULL
) STRICT;

CREATE TABLE credentials (
	service TEXT PRIMARY KEY,
	body TEXT NOT NULL
) STRICT;

CREATE TABLE auth (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	username TEXT NOT NULL,
	salt BLOB NOT NULL,
	hash BLOB NOT NULL,
	secret BLOB NOT NULL,
	agent_token TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	origin TEXT UNIQUE,
	at INTEGER NOT NULL,
	level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
	type TEXT NOT NULL,
	service TEXT NOT NULL DEFAULT '',
	group_name TEXT NOT NULL DEFAULT '',
	message TEXT NOT NULL,
	detail TEXT
) STRICT;
CREATE INDEX events_at ON events(at);
`

// schemaV2 keeps what the supervisors must remember across a daemon restart: the owner's intent and the circuit breaker
const schemaV2 = `
CREATE TABLE unit_state (
	kind TEXT NOT NULL CHECK (kind IN ('service', 'app')),
	key TEXT NOT NULL,
	intent TEXT NOT NULL DEFAULT '' CHECK (intent IN ('', 'run', 'stopped')),
	unit TEXT NOT NULL,
	breaker TEXT NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (kind, key)
) STRICT;
`

// schemaV3 is the app manager's record per registered app: its manifest, the installed and previous build, and the release cache
const schemaV3 = `
CREATE TABLE app_manage (
	id TEXT PRIMARY KEY,
	manifest TEXT NOT NULL,
	source TEXT NOT NULL CHECK (source IN ('manifest', 'discovered')),
	version TEXT NOT NULL DEFAULT '',
	previous TEXT NOT NULL DEFAULT '',
	etag TEXT NOT NULL DEFAULT '',
	release TEXT NOT NULL DEFAULT '',
	checked_at INTEGER NOT NULL DEFAULT 0,
	updated_at INTEGER NOT NULL
) STRICT;
`

// LatestVersion is the schema this binary writes
func LatestVersion() int { return migrations[len(migrations)-1].version }

const snapshotsKept = 3

func ensureVersionTable(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL) STRICT`)
	if err != nil {
		return fmt.Errorf("create schema_version: %w", err)
	}
	return nil
}

func schemaVersion(ctx context.Context, db *sql.DB) (int, error) {
	var v int
	if err := db.QueryRowContext(ctx, `SELECT COALESCE(MAX(version), 0) FROM schema_version`).Scan(&v); err != nil {
		return 0, fmt.Errorf("read schema version: %w", err)
	}
	return v, nil
}

// migrate applies each pending step in its own transaction, after a snapshot of a database that already held data
func migrate(ctx context.Context, db *sql.DB, dataDir string, from int) error {
	if from > 0 && from < LatestVersion() {
		if err := snapshot(ctx, db, dataDir, from); err != nil {
			return err
		}
	}
	for _, m := range migrations {
		if m.version <= from {
			continue
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, m.sql); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("migration %d: %w", m.version, err)
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO schema_version(version, applied_at) VALUES (?, ?)`, m.version, time.Now().UnixMilli()); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("record migration %d: %w", m.version, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %d: %w", m.version, err)
		}
	}
	return nil
}

func snapshotDir(dataDir string) string { return filepath.Join(dataDir, "snapshots") }

func snapshot(ctx context.Context, db *sql.DB, dataDir string, version int) error {
	dir := snapshotDir(dataDir)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create snapshot dir: %w", err)
	}
	path := filepath.Join(dir, fmt.Sprintf("hx-webxd-%d-v%d.db", time.Now().UnixMilli(), version))
	if _, err := db.ExecContext(ctx, `VACUUM INTO ?`, path); err != nil {
		return fmt.Errorf("snapshot before migration: %w", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return err
	}
	return pruneSnapshots(dir)
}

func pruneSnapshots(dir string) error {
	// Names start with a fixed-width millisecond stamp, so reverse name order is newest first
	names, err := filepath.Glob(filepath.Join(dir, "hx-webxd-*.db"))
	if err != nil {
		return err
	}
	sort.Sort(sort.Reverse(sort.StringSlice(names)))
	for i := snapshotsKept; i < len(names); i++ {
		if err := os.Remove(names[i]); err != nil {
			return err
		}
	}
	return nil
}
