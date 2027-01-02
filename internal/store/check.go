package store

import (
	"context"
	"errors"
	"fmt"
	"os"
)

// Preflight is what an upgrade to this binary would do to a data dir
type Preflight struct {
	Exists   bool
	Version  int
	Latest   int
	Pending  int
	Problems []string
}

// Check inspects the data dir's database without changing it. Pending migrations are rehearsed on a copy
func Check(ctx context.Context, dataDir string) (Preflight, error) {
	p := Preflight{Latest: LatestVersion()}
	if _, err := os.Stat(DBPath(dataDir)); errors.Is(err, os.ErrNotExist) {
		return p, nil
	}
	p.Exists = true
	s, err := OpenReadOnly(ctx, DBPath(dataDir))
	if err != nil {
		p.Problems = append(p.Problems, fmt.Sprintf("cannot open database: %v", err))
		return p, nil
	}
	defer s.Close()
	p.Version = s.Version()
	if res, err := s.QuickCheck(ctx); err != nil || res != "ok" {
		p.Problems = append(p.Problems, fmt.Sprintf("integrity check failed: %s %v", res, err))
		return p, nil
	}
	switch {
	case p.Version > p.Latest:
		p.Problems = append(p.Problems, fmt.Sprintf("database schema is v%d, newer than this binary's v%d; it would run read-only", p.Version, p.Latest))
	case p.Version < p.Latest:
		p.Pending = p.Latest - p.Version
		if err := rehearse(ctx, s); err != nil {
			p.Problems = append(p.Problems, fmt.Sprintf("migration rehearsal failed: %v", err))
		}
	}
	return p, nil
}

func rehearse(ctx context.Context, s *Store) error {
	tmp, err := os.MkdirTemp("", "hx-webxd-check-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, DBPath(tmp)); err != nil {
		return fmt.Errorf("copy database: %w", err)
	}
	migrated, err := Open(ctx, tmp)
	if err != nil {
		return err
	}
	defer migrated.Close()
	if res, err := migrated.QuickCheck(ctx); err != nil || res != "ok" {
		return fmt.Errorf("integrity after migration: %s %v", res, err)
	}
	return nil
}
