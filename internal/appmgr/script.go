package appmgr

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/hxapp"
)

const (
	scriptTimeout = 20 * time.Minute
	scriptOutput  = 16 << 10
)

// tail keeps the last n bytes written, so a chatty script cannot grow the daemon's memory
type tail struct {
	buf bytes.Buffer
	n   int
}

func (t *tail) Write(p []byte) (int, error) {
	t.buf.Write(p)
	if over := t.buf.Len() - t.n; over > 0 {
		t.buf.Next(over)
	}
	return len(p), nil
}

// runScript runs the app's own updater with APPS_DIR set; a script that is a release asset must match the release's sums first
func (m *Manager) runScript(ctx context.Context, v Managed, up *hxapp.Update, rel Release, args []string, res *UpdateResult) error {
	s := up.Script
	prog := s.Path
	var argv []string
	if rest, ok := strings.CutPrefix(prog, "~/"); ok {
		prog = filepath.Join(m.cfg.Home, rest)
	}
	if s.Asset != "" {
		dir, err := os.MkdirTemp("", "hx-webx-script-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(dir)
		if prog, err = m.fetchScript(ctx, rel, *up.GitHub, s.Asset, dir); err != nil {
			return err
		}
		argv = []string{"/bin/bash", prog}
	} else {
		if _, err := os.Stat(prog); err != nil {
			return fmt.Errorf("update script: %w", err)
		}
		argv = []string{prog}
	}
	argv = append(argv, args...)
	ctx, cancel := context.WithTimeout(ctx, scriptTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = m.cfg.Home
	cmd.Env = append(os.Environ(), "HOME="+m.cfg.Home, "APPS_DIR="+m.cfg.AppsDir, "HX_WEBX_APP="+string(v.ID))
	out := &tail{n: scriptOutput}
	cmd.Stdout, cmd.Stderr = out, out
	err := cmd.Run()
	if text := strings.TrimSpace(out.buf.String()); text != "" {
		res.Notes = append(res.Notes, "script: "+lastLines(text, 8))
	}
	if err != nil {
		return fmt.Errorf("update script %s: %w", filepath.Base(prog), err)
	}
	return nil
}

// fetchScript downloads the script asset into dir and refuses it unless its sha256 is in the release's sums
func (m *Manager) fetchScript(ctx context.Context, rel Release, gh hxapp.GitHub, name, dir string) (string, error) {
	if rel.Tag == "" {
		var err error
		if rel, _, _, err = m.fetchRelease(ctx, gh, "", nil); err != nil {
			return "", err
		}
	}
	a, ok := rel.asset(name)
	if !ok {
		return "", fmt.Errorf("release %s has no %s", rel.Tag, name)
	}
	sum, err := m.expectedSum(ctx, rel, gh, a)
	if err != nil {
		return "", err
	}
	if sum == "" {
		return "", fmt.Errorf("%s is not listed in the release's sums; not run", name)
	}
	var buf bytes.Buffer
	if _, err := m.download(ctx, a.URL, &buf, maxScript, requestTimeout); err != nil {
		return "", err
	}
	h := sha256.Sum256(buf.Bytes())
	if got := hex.EncodeToString(h[:]); got != sum {
		return "", fmt.Errorf("%s: sha256 %s does not match the release's %s; not run", name, got, sum)
	}
	p := filepath.Join(dir, name)
	return p, os.WriteFile(p, buf.Bytes(), 0o700)
}

func lastLines(s string, n int) string {
	lines := strings.Split(s, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, " | ")
}
