package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/group"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/service"
)

// Batch is a set of records written in one transaction; each replaces the row with the same key
type Batch struct {
	Services    []service.Service
	Groups      []group.Group
	Apps        []app.App
	Notify      *notify.Config
	Credentials map[service.Name]secret.Credential
	Auth        *secret.Auth
	Events      []OriginEvent
}

// OriginEvent carries where an imported event came from, so importing it twice stores it once
type OriginEvent struct {
	Origin string
	event.Event
}

// Apply writes the batch atomically: all of it or none of it
func (s *Store) Apply(ctx context.Context, b Batch) error {
	if s.ReadOnly != "" {
		return fmt.Errorf("%w: %s", ErrReadOnly, s.ReadOnly)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	steps := []func(context.Context, *sql.Tx, Batch) error{putServices, putGroups, putApps, putNotify, putCredentials, putAuth, putEvents}
	for _, step := range steps {
		if err := step(ctx, tx, b); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func putServices(ctx context.Context, tx *sql.Tx, b Batch) error {
	for _, sv := range b.Services {
		env, err := nullJSON(sv.Deploy.Env)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO services (name, host, port, protocol, path, health_path, description,
			workdir, start_command, icon, egress_group, source, created_at, updated_at, ttl_ms, pinned, env, pre_start,
			stop_timeout_ms, ready_timeout_ms, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			sv.Name, sv.Host, sv.Port, sv.Protocol, sv.Path, sv.HealthPath, sv.Description, sv.Workdir, sv.StartCommand,
			sv.Icon, sv.EgressGroup, sv.Source, sv.CreatedAt.UnixMilli(), sv.UpdatedAt.UnixMilli(), sv.TTL.Milliseconds(),
			sv.Pinned, env, sv.Deploy.PreStart, nullMillis(sv.Deploy.StopTimeout), nullMillis(sv.Deploy.ReadyTimeout), nullRaw(sv.Extra))
		if err != nil {
			return fmt.Errorf("write service %s: %w", sv.Name, err)
		}
	}
	return nil
}

func putGroups(ctx context.Context, tx *sql.Tx, b Batch) error {
	for _, g := range b.Groups {
		_, err := tx.ExecContext(ctx, `INSERT INTO groups (name, title, description, sort_order, source, created_at, updated_at, extra)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET title = excluded.title, description = excluded.description,
			sort_order = excluded.sort_order, source = excluded.source, created_at = excluded.created_at,
			updated_at = excluded.updated_at, extra = excluded.extra`,
			g.Name, g.Title, g.Description, g.Order, g.Source, g.CreatedAt.UnixMilli(), g.UpdatedAt.UnixMilli(), nullRaw(g.Extra))
		if err != nil {
			return fmt.Errorf("write group %s: %w", g.Name, err)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM group_members WHERE group_name = ?`, g.Name); err != nil {
			return err
		}
		for i, m := range g.Members {
			if _, err := tx.ExecContext(ctx, `INSERT INTO group_members (group_name, position, service) VALUES (?, ?, ?)`, g.Name, i, m); err != nil {
				return fmt.Errorf("write group %s members: %w", g.Name, err)
			}
		}
	}
	return nil
}

func putApps(ctx context.Context, tx *sql.Tx, b Batch) error {
	for _, a := range b.Apps {
		runner, err := app.MarshalRunner(a.Runner)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO apps (id, title, kind, runner, desktop_id, icon, url, health_url,
			pinned, autostart, created_at, updated_at, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			a.ID, a.Title, a.Kind, string(runner), a.DesktopID, a.Icon, a.URL, a.HealthURL, a.Pinned, a.Autostart,
			a.CreatedAt.UnixMilli(), a.UpdatedAt.UnixMilli(), nullRaw(a.Extra))
		if err != nil {
			return fmt.Errorf("write app %s: %w", a.ID, err)
		}
	}
	return nil
}

func putNotify(ctx context.Context, tx *sql.Tx, b Batch) error {
	if b.Notify == nil {
		return nil
	}
	body, err := json.Marshal(b.Notify)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO notify_config (id, body) VALUES (1, ?)`, string(body))
	return err
}

func putCredentials(ctx context.Context, tx *sql.Tx, b Batch) error {
	for name, c := range b.Credentials {
		body, err := secret.MarshalCredential(c)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO credentials (service, body) VALUES (?, ?)`, name, string(body)); err != nil {
			return fmt.Errorf("write credential for %s: %w", name, err)
		}
	}
	return nil
}

func putAuth(ctx context.Context, tx *sql.Tx, b Batch) error {
	if b.Auth == nil {
		return nil
	}
	a := b.Auth
	_, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO auth (id, username, salt, hash, secret, agent_token, created_at, updated_at)
		VALUES (1, ?, ?, ?, ?, ?, ?, ?)`, a.Username, a.Salt, a.Hash, a.Secret, a.AgentToken, a.CreatedAt.UnixMilli(), a.UpdatedAt.UnixMilli())
	return err
}

func putEvents(ctx context.Context, tx *sql.Tx, b Batch) error {
	for _, e := range b.Events {
		_, err := tx.ExecContext(ctx, `INSERT INTO events (origin, at, level, type, service, group_name, message, detail)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(origin) DO NOTHING`,
			e.Origin, e.At.UnixMilli(), e.Level, e.Type, e.Service, e.Group, e.Message, nullRaw(e.Detail))
		if err != nil {
			return fmt.Errorf("write event %s: %w", e.Origin, err)
		}
	}
	return nil
}

func nullRaw(b json.RawMessage) any {
	if len(b) == 0 {
		return nil
	}
	return string(b)
}

func nullJSON(m map[string]string) (any, error) {
	if len(m) == 0 {
		return nil, nil
	}
	b, err := json.Marshal(m)
	return string(b), err
}

func nullMillis(d *time.Duration) any {
	if d == nil {
		return nil
	}
	return d.Milliseconds()
}
