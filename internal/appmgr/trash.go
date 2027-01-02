package appmgr

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Trashed is one file moved to the freedesktop trash; Info is its .trashinfo, which the file manager restores from
type Trashed struct {
	From string `json:"from"`
	To   string `json:"to"`
	Info string `json:"info"`
}

// Trash moves files a fresh scan lists under a finding's Trash into the home trash. Any other path fails the whole call
// before anything moves; nothing is ever removed
func (m *Manager) Trash(ctx context.Context, paths []string) ([]Trashed, error) {
	if len(paths) == 0 {
		return nil, errors.New("name the files to trash; scan lists them")
	}
	rep, err := m.Scan(ctx)
	if err != nil {
		return nil, err
	}
	allowed := map[string]bool{}
	for _, f := range rep.Findings {
		for _, p := range f.Trash {
			allowed[p] = true
		}
	}
	for _, p := range paths {
		if !allowed[filepath.Clean(p)] {
			return nil, fmt.Errorf("%s is not a file the scan reports as removable; nothing moved", p)
		}
	}
	files, info := filepath.Join(m.TrashDir(), "files"), filepath.Join(m.TrashDir(), "info")
	for _, d := range []string{files, info} {
		if err := os.MkdirAll(d, 0o700); err != nil {
			return nil, err
		}
	}
	var out []Trashed
	for _, p := range paths {
		t, err := m.trashOne(filepath.Clean(p), files, info)
		if err != nil {
			return out, err
		}
		out = append(out, t)
	}
	return out, nil
}

func (m *Manager) trashOne(p, files, info string) (Trashed, error) {
	base := filepath.Base(p)
	for i := 0; ; i++ {
		name := base
		if i > 0 {
			name = fmt.Sprintf("%s.%d", base, i)
		}
		infoPath := filepath.Join(info, name+".trashinfo")
		// O_EXCL on the info file reserves the name, as the trash spec asks
		f, err := os.OpenFile(infoPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return Trashed{}, err
		}
		body := "[Trash Info]\nPath=" + escapePath(p) + "\nDeletionDate=" + m.cfg.Now().Format("2006-01-02T15:04:05") + "\n"
		_, werr := f.WriteString(body)
		cerr := f.Close()
		dst := filepath.Join(files, name)
		if werr == nil && cerr == nil {
			if _, err := os.Lstat(dst); errors.Is(err, os.ErrNotExist) {
				if err := os.Rename(p, dst); err == nil {
					return Trashed{From: p, To: dst, Info: infoPath}, nil
				} else {
					werr = fmt.Errorf("move %s to the trash: %w", p, err)
				}
			} else {
				_ = os.Remove(infoPath)
				continue
			}
		}
		_ = os.Remove(infoPath)
		if werr == nil {
			werr = cerr
		}
		return Trashed{}, werr
	}
}

// escapePath percent-encodes each path segment, keeping the slashes
func escapePath(p string) string {
	parts := strings.Split(p, "/")
	for i, s := range parts {
		parts[i] = url.PathEscape(s)
	}
	return strings.Join(parts, "/")
}
