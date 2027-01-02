package appmgr

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/hxapp"
)

// CheckResult compares the installed build with the newest release
type CheckResult struct {
	ID        app.ID `json:"id"`
	Installed string `json:"installed"`
	Latest    string `json:"latest"`
	Newer     bool   `json:"newer"`
	URL       string `json:"url,omitempty"`
	release   Release
}

// UpdateOptions: Force installs even when not newer; Restart restarts the app's unit when it was running
type UpdateOptions struct {
	Force   bool
	Restart bool
}

// UpdateResult says what an update or rollback did
type UpdateResult struct {
	ID      app.ID `json:"id"`
	From    string `json:"from"`
	To      string `json:"to"`
	Changed bool   `json:"changed"`
	// Method is download, script or rollback; Verified is sha256, unverified or script
	Method    string   `json:"method"`
	Verified  string   `json:"verified,omitempty"`
	Path      string   `json:"path,omitempty"`
	Previous  string   `json:"previous,omitempty"`
	Restarted bool     `json:"restarted"`
	Notes     []string `json:"notes,omitempty"`
}

// ErrNoUpdate answers an update or check for an app that declares no update source
var ErrNoUpdate = errors.New("app declares no update source")

func (m *Manager) updatable(ctx context.Context, id app.ID) (Managed, *hxapp.Update, error) {
	v, err := m.Get(ctx, id)
	if err != nil {
		return v, nil, err
	}
	if v.Manifest == nil || v.Manifest.Update == nil {
		return v, nil, fmt.Errorf("%s: %w", id, ErrNoUpdate)
	}
	return v, v.Manifest.Update, nil
}

// installedVersion reads the version off the build the stable symlink points at, else the recorded one
func (m *Manager) installedVersion(v Managed) string {
	if v.Manifest != nil {
		if img, ok := v.Manifest.Launch.(hxapp.AppImage); ok {
			if t, err := filepath.EvalSymlinks(img.Link(m.cfg.AppsDir)); err == nil {
				if _, ver := SplitAppImage(t); ver != "" {
					return ver
				}
			}
		}
	}
	return v.row.Version
}

// Check asks GitHub for the newest release and records the answer; an unchanged release costs a 304
func (m *Manager) Check(ctx context.Context, id app.ID) (CheckResult, error) {
	v, up, err := m.updatable(ctx, id)
	if err != nil {
		return CheckResult{}, err
	}
	if up.GitHub == nil {
		return CheckResult{}, fmt.Errorf("%s updates by its script only; there is no release to check", id)
	}
	rel, body, etag, err := m.fetchRelease(ctx, *up.GitHub, v.row.ETag, v.row.Release)
	if err != nil {
		return CheckResult{}, err
	}
	row := v.row
	row.ETag, row.Release, row.CheckedAt = etag, body, m.cfg.Now()
	if err := m.store.PutManaged(ctx, row); err != nil {
		return CheckResult{}, err
	}
	inst := m.installedVersion(v)
	return CheckResult{ID: id, Installed: inst, Latest: rel.Version(), URL: rel.HTMLURL, release: rel,
		Newer: inst == "" || CompareVersions(rel.Version(), inst) > 0}, nil
}

// Update installs the newest release: by the app's own script when it declares one, else by downloading the AppImage
// next to the current build, verifying it and switching the symlink with one rename. The replaced build moves to .old
// for Rollback; nothing is deleted
func (m *Manager) Update(ctx context.Context, id app.ID, o UpdateOptions) (UpdateResult, error) {
	v, up, err := m.updatable(ctx, id)
	if err != nil {
		return UpdateResult{}, err
	}
	res := UpdateResult{ID: id, From: m.installedVersion(v)}
	var chk CheckResult
	if up.GitHub != nil {
		if chk, err = m.Check(ctx, id); err != nil {
			return res, err
		}
		if v, err = m.Get(ctx, id); err != nil {
			return res, err
		}
		if !chk.Newer && !o.Force {
			res.To, res.Method = res.From, "none"
			res.Notes = append(res.Notes, "up to date: "+chk.Latest)
			return res, nil
		}
	}
	if up.Script != nil {
		res.Method, res.Verified = "script", "script"
		if err := m.runScript(ctx, v, up, chk.release, up.Script.Args, &res); err != nil {
			return res, err
		}
		res.To = m.installedVersion(v)
		if res.To == res.From && chk.Latest != "" {
			if _, isImage := v.Manifest.Launch.(hxapp.AppImage); !isImage {
				res.To = chk.Latest
			}
		}
	} else {
		res.Method = "download"
		if err := m.install(ctx, v, *up.GitHub, chk.release, &res); err != nil {
			return res, err
		}
	}
	res.Changed = res.To != res.From || res.Method == "script"
	row := v.row
	row.Version = res.To
	if res.Previous != "" {
		row.Previous = res.Previous
	}
	if err := m.store.PutManaged(ctx, row); err != nil {
		return res, err
	}
	m.restart(ctx, v, o.Restart, &res)
	return res, nil
}

// install downloads the release's AppImage into the apps dir and switches the symlink to it
func (m *Manager) install(ctx context.Context, v Managed, gh hxapp.GitHub, rel Release, res *UpdateResult) error {
	img := v.Manifest.Launch.(hxapp.AppImage)
	a, err := rel.match(gh.Asset)
	if err != nil {
		return err
	}
	if filepath.Base(a.Name) != a.Name || !isAppImage(a.Name) {
		return fmt.Errorf("asset %q is not a plain .AppImage file name", a.Name)
	}
	if a.Size > maxAppImage {
		return fmt.Errorf("asset %s is %d bytes, over the %d limit", a.Name, a.Size, int64(maxAppImage))
	}
	sum, err := m.expectedSum(ctx, rel, gh, a)
	if err != nil {
		return err
	}
	res.Verified = "unverified"
	if sum != "" {
		res.Verified = "sha256"
	} else {
		res.Notes = append(res.Notes, "the release publishes no sha256 for "+a.Name+"; installed unverified")
	}
	final := filepath.Join(m.cfg.AppsDir, a.Name)
	if err := m.fetchTo(ctx, a, sum, final); err != nil {
		return err
	}
	prev, err := m.swap(img.Link(m.cfg.AppsDir), final)
	if err != nil {
		return err
	}
	_, res.To = SplitAppImage(final)
	if res.To == "" {
		res.To = rel.Version()
	}
	res.Path, res.Previous = final, prev
	return nil
}

// fetchTo downloads into a temp file beside final, checks size and sha256, then renames it into place
func (m *Manager) fetchTo(ctx context.Context, a Asset, sum, final string) error {
	if sum != "" {
		if got, err := fileSum(final); err == nil && got == sum {
			return nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(final), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(final), ".hx-webx-*.part")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	h := sha256.New()
	n, err := m.download(ctx, a.URL, io.MultiWriter(tmp, h), maxAppImage, downloadTimeout)
	if err != nil {
		return err
	}
	if a.Size > 0 && n != a.Size {
		return fmt.Errorf("%s: got %d bytes, the release says %d; nothing changed", a.Name, n, a.Size)
	}
	if got := hex.EncodeToString(h.Sum(nil)); sum != "" && got != sum {
		return fmt.Errorf("%s: sha256 %s does not match the release's %s; nothing changed", a.Name, got, sum)
	}
	if err := tmp.Chmod(0o755); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), final)
}

func fileSum(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// swap points link at target with one rename and moves the build it pointed at into .old, returning where that went.
// A link that is a plain file is hard-linked into .old first, so the rename cannot lose it
func (m *Manager) swap(link, target string) (string, error) {
	old := ""
	li, err := os.Lstat(link)
	switch {
	case err == nil && li.Mode()&os.ModeSymlink != 0:
		old, _ = filepath.EvalSymlinks(link)
	case err == nil && li.Mode().IsRegular():
		name, _ := SplitAppImage(link)
		keep, err := m.oldPath(name + "-prev-" + strconv.FormatInt(m.cfg.Now().Unix(), 10) + ".AppImage")
		if err != nil {
			return "", err
		}
		if err := os.Link(link, keep); err != nil {
			return "", fmt.Errorf("keep %s before replacing it: %w", link, err)
		}
		old = keep
	case err != nil && !errors.Is(err, os.ErrNotExist):
		return "", err
	}
	tmp := link + ".hx-webx-new"
	_ = os.Remove(tmp)
	rel := target
	if filepath.Dir(target) == filepath.Dir(link) {
		rel = filepath.Base(target)
	}
	if err := os.Symlink(rel, tmp); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, link); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	realTarget, _ := filepath.EvalSymlinks(target)
	if old == "" || old == realTarget || filepath.Dir(old) != filepath.Clean(m.cfg.AppsDir) {
		return old, nil
	}
	dst, err := m.oldPath(filepath.Base(old))
	if err != nil {
		return "", err
	}
	if err := os.Rename(old, dst); err != nil {
		return "", fmt.Errorf("move the replaced build to .old: %w", err)
	}
	return dst, nil
}

// oldPath is a free name in .old for base
func (m *Manager) oldPath(base string) (string, error) {
	if err := os.MkdirAll(m.OldDir(), 0o755); err != nil {
		return "", err
	}
	p := filepath.Join(m.OldDir(), base)
	for i := 1; ; i++ {
		if _, err := os.Lstat(p); errors.Is(err, os.ErrNotExist) {
			return p, nil
		}
		p = filepath.Join(m.OldDir(), fmt.Sprintf("%s.%d", base, i))
	}
}

// Rollback returns to the previous build: the app's script rollback when it declares one, else the symlink goes back
// to the recorded previous build (or the newest one in .old) and the current build moves to .old, so a second rollback undoes the first
func (m *Manager) Rollback(ctx context.Context, id app.ID, o UpdateOptions) (UpdateResult, error) {
	v, err := m.Get(ctx, id)
	if err != nil {
		return UpdateResult{}, err
	}
	if v.Manifest == nil {
		return UpdateResult{}, fmt.Errorf("%s has no manifest; register it with app add first", id)
	}
	res := UpdateResult{ID: id, From: m.installedVersion(v), Method: "rollback"}
	if up := v.Manifest.Update; up != nil && up.Script != nil && len(up.Script.Rollback) > 0 {
		if err := m.runScript(ctx, v, up, Release{}, up.Script.Rollback, &res); err != nil {
			return res, err
		}
	} else {
		img, ok := v.Manifest.Launch.(hxapp.AppImage)
		if !ok {
			return res, fmt.Errorf("%s is not an AppImage and its script declares no rollback", id)
		}
		prev, err := m.previousBuild(v, img)
		if err != nil {
			return res, err
		}
		target := prev
		if filepath.Dir(prev) == m.OldDir() {
			target = filepath.Join(m.cfg.AppsDir, filepath.Base(prev))
			if _, err := os.Lstat(target); err == nil {
				return res, fmt.Errorf("%s already exists; move it away or trash it first", target)
			}
			if err := os.Rename(prev, target); err != nil {
				return res, err
			}
		}
		if res.Previous, err = m.swap(img.Link(m.cfg.AppsDir), target); err != nil {
			return res, err
		}
		res.Path = target
	}
	res.To = m.installedVersion(v)
	res.Changed = res.To != res.From || res.Path != ""
	row := v.row
	row.Version, row.Previous = res.To, res.Previous
	if err := m.store.PutManaged(ctx, row); err != nil {
		return res, err
	}
	m.restart(ctx, v, o.Restart, &res)
	return res, nil
}

// previousBuild is the recorded previous build, else the newest build of this app in .old
func (m *Manager) previousBuild(v Managed, img hxapp.AppImage) (string, error) {
	if p := v.row.Previous; p != "" {
		if _, err := os.Stat(p); err == nil {
			return p, nil
		}
	}
	cur, _ := filepath.EvalSymlinks(img.Link(m.cfg.AppsDir))
	var olds []Source
	for _, s := range m.appImages(m.OldDir(), SrcOld) {
		if s.key == baseKey(img.Name) && !s.Link && s.Path != cur {
			olds = append(olds, s)
		}
	}
	if len(olds) == 0 {
		return "", fmt.Errorf("no previous build of %s in %s", img.Name, m.OldDir())
	}
	sort.Slice(olds, func(i, j int) bool {
		if c := CompareVersions(olds[i].Version, olds[j].Version); c != 0 {
			return c > 0
		}
		return olds[i].ModTime.After(olds[j].ModTime)
	})
	return olds[0].Path, nil
}

// restart restarts the app's unit only when asked and only when it was running; it never starts a stopped app
func (m *Manager) restart(ctx context.Context, v Managed, asked bool, res *UpdateResult) {
	if !res.Changed || m.cfg.Units == nil {
		return
	}
	st, err := m.cfg.Units.Show(ctx, v.Unit)
	running := err == nil && len(st) == 1 && st[0].Running()
	switch {
	case !running:
		return
	case !asked:
		res.Notes = append(res.Notes, v.Unit+" keeps running the old build until it is restarted")
	default:
		if err := m.cfg.Units.Restart(ctx, v.Unit); err != nil {
			res.Notes = append(res.Notes, "restart "+v.Unit+": "+err.Error())
			return
		}
		res.Restarted = true
	}
}
