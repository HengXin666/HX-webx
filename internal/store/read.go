package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/group"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/rawjson"
	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/service"
)

// Counts is how many rows each kind of record has
type Counts struct {
	Services, Groups, Apps, Credentials, Events int
	Notify, Auth                                bool
}

func (s *Store) Counts(ctx context.Context) (Counts, error) {
	var c Counts
	var n, a int
	err := s.db.QueryRowContext(ctx, `SELECT (SELECT COUNT(*) FROM services), (SELECT COUNT(*) FROM groups), (SELECT COUNT(*) FROM apps),
		(SELECT COUNT(*) FROM credentials), (SELECT COUNT(*) FROM events), (SELECT COUNT(*) FROM notify_config), (SELECT COUNT(*) FROM auth)`).
		Scan(&c.Services, &c.Groups, &c.Apps, &c.Credentials, &c.Events, &n, &a)
	c.Notify, c.Auth = n > 0, a > 0
	return c, err
}

// Services lists services by name
func (s *Store) Services(ctx context.Context) ([]service.Service, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT name, host, port, protocol, path, health_path, description, workdir, start_command,
		icon, egress_group, source, created_at, updated_at, ttl_ms, pinned, env, pre_start, stop_timeout_ms, ready_timeout_ms, extra
		FROM services ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []service.Service
	for rows.Next() {
		var sv service.Service
		var created, updated, ttl int64
		var env, extra sql.NullString
		var stop, ready sql.NullInt64
		if err := rows.Scan(&sv.Name, &sv.Host, &sv.Port, &sv.Protocol, &sv.Path, &sv.HealthPath, &sv.Description, &sv.Workdir,
			&sv.StartCommand, &sv.Icon, &sv.EgressGroup, &sv.Source, &created, &updated, &ttl, &sv.Pinned, &env,
			&sv.Deploy.PreStart, &stop, &ready, &extra); err != nil {
			return nil, err
		}
		sv.CreatedAt, sv.UpdatedAt, sv.TTL = time.UnixMilli(created), time.UnixMilli(updated), time.Duration(ttl)*time.Millisecond
		if env.Valid {
			if err := json.Unmarshal([]byte(env.String), &sv.Deploy.Env); err != nil {
				return nil, err
			}
		}
		sv.Deploy.StopTimeout, sv.Deploy.ReadyTimeout = millisPtr(stop), millisPtr(ready)
		sv.Extra = raw(extra)
		out = append(out, sv)
	}
	return out, rows.Err()
}

// Groups lists groups by order, then name, with members in start order
func (s *Store) Groups(ctx context.Context) ([]group.Group, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT name, title, description, sort_order, source, created_at, updated_at, extra,
		COALESCE((SELECT json_group_array(service) FROM (SELECT service FROM group_members WHERE group_name = g.name ORDER BY position)), '[]')
		FROM groups g ORDER BY sort_order, name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []group.Group
	for rows.Next() {
		var g group.Group
		var created, updated int64
		var extra sql.NullString
		var members string
		if err := rows.Scan(&g.Name, &g.Title, &g.Description, &g.Order, &g.Source, &created, &updated, &extra, &members); err != nil {
			return nil, err
		}
		if err := json.Unmarshal([]byte(members), &g.Members); err != nil {
			return nil, err
		}
		if len(g.Members) == 0 {
			g.Members = nil
		}
		g.CreatedAt, g.UpdatedAt, g.Extra = time.UnixMilli(created), time.UnixMilli(updated), raw(extra)
		out = append(out, g)
	}
	return out, rows.Err()
}

// Apps lists apps by id
func (s *Store) Apps(ctx context.Context) ([]app.App, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, title, kind, runner, desktop_id, icon, url, health_url, pinned, autostart,
		created_at, updated_at, extra FROM apps ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []app.App
	for rows.Next() {
		var a app.App
		var runner string
		var created, updated int64
		var extra sql.NullString
		if err := rows.Scan(&a.ID, &a.Title, &a.Kind, &runner, &a.DesktopID, &a.Icon, &a.URL, &a.HealthURL, &a.Pinned, &a.Autostart,
			&created, &updated, &extra); err != nil {
			return nil, err
		}
		if a.Runner, err = app.UnmarshalRunner([]byte(runner), a.Kind); err != nil {
			return nil, err
		}
		a.CreatedAt, a.UpdatedAt, a.Extra = time.UnixMilli(created), time.UnixMilli(updated), raw(extra)
		out = append(out, a)
	}
	return out, rows.Err()
}

// Notify is nil when no config was stored
func (s *Store) Notify(ctx context.Context) (*notify.Config, error) {
	var body string
	err := s.db.QueryRowContext(ctx, `SELECT body FROM notify_config WHERE id = 1`).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	o, err := rawjson.ParseObject([]byte(body))
	if err != nil {
		return nil, err
	}
	c, err := notify.Parse(o)
	return &c, err
}

func (s *Store) Credentials(ctx context.Context) (map[service.Name]secret.Credential, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT service, body FROM credentials`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[service.Name]secret.Credential{}
	for rows.Next() {
		var name service.Name
		var body string
		if err := rows.Scan(&name, &body); err != nil {
			return nil, err
		}
		if out[name], err = secret.ParseCredential([]byte(body)); err != nil {
			return nil, err
		}
	}
	return out, rows.Err()
}

// Auth is nil when no login was stored
func (s *Store) Auth(ctx context.Context) (*secret.Auth, error) {
	var a secret.Auth
	var created, updated int64
	err := s.db.QueryRowContext(ctx, `SELECT username, salt, hash, secret, agent_token, created_at, updated_at FROM auth WHERE id = 1`).
		Scan(&a.Username, &a.Salt, &a.Hash, &a.Secret, &a.AgentToken, &created, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	a.CreatedAt, a.UpdatedAt = time.UnixMilli(created), time.UnixMilli(updated)
	return &a, err
}

func millisPtr(n sql.NullInt64) *time.Duration {
	if !n.Valid {
		return nil
	}
	d := time.Duration(n.Int64) * time.Millisecond
	return &d
}

func raw(s sql.NullString) json.RawMessage {
	if !s.Valid {
		return nil
	}
	return json.RawMessage(s.String)
}
