package appmgr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/hxapp"
	"github.com/HengXin666/HX-webx/internal/store"
)

// Managed is one registered app as the manager sees it; Manifest is nil for an app registered before the manager (Node import)
type Managed struct {
	App      app.App         `json:"-"`
	ID       app.ID          `json:"id"`
	Title    string          `json:"title"`
	Manifest *hxapp.Manifest `json:"-"`
	Source   string          `json:"source,omitempty"`
	Version  string          `json:"version,omitempty"`
	Previous string          `json:"previous,omitempty"`
	// Latest is the newest release seen by the last check, empty before one
	Latest string `json:"latest,omitempty"`
	Unit   string `json:"unit"`
	row    store.Managed
}

// List returns every registered app with the manager's record when it has one
func (m *Manager) List(ctx context.Context) ([]Managed, error) {
	if m.store == nil {
		return nil, nil
	}
	apps, err := m.store.Apps(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := m.store.ManagedApps(ctx)
	if err != nil {
		return nil, err
	}
	byID := map[app.ID]store.Managed{}
	for _, r := range rows {
		byID[r.ID] = r
	}
	out := make([]Managed, 0, len(apps))
	for _, a := range apps {
		v := Managed{App: a, ID: a.ID, Title: a.Title, Unit: unitOf(a)}
		if r, ok := byID[a.ID]; ok {
			v.row, v.Source, v.Version, v.Previous = r, r.Source, r.Version, r.Previous
			if mf, err := hxapp.Parse(r.Manifest); err == nil {
				v.Manifest = &mf
			}
			var rel Release
			if len(r.Release) > 0 && json.Unmarshal(r.Release, &rel) == nil {
				v.Latest = rel.Version()
			}
		}
		out = append(out, v)
	}
	return out, nil
}

// Get is List narrowed to one id
func (m *Manager) Get(ctx context.Context, id app.ID) (Managed, error) {
	all, err := m.List(ctx)
	if err != nil {
		return Managed{}, err
	}
	for _, v := range all {
		if v.ID == id {
			return v, nil
		}
	}
	return Managed{}, fmt.Errorf("app %s: %w", id, store.ErrNotFound)
}

func unitOf(a app.App) string {
	if u, ok := a.Runner.(app.Unit); ok {
		return u.Unit
	}
	return "hx-app-" + string(a.ID) + ".service"
}

// Register stores the manifest's app; registering the same id again replaces its manifest and keeps its install state
func (m *Manager) Register(ctx context.Context, mf hxapp.Manifest, source string) (Managed, error) {
	body, err := hxapp.Marshal(mf)
	if err != nil {
		return Managed{}, err
	}
	row := store.Managed{ID: mf.ID, Manifest: body, Source: source}
	a := mf.App(m.cfg.AppsDir, m.cfg.Now())
	if prev, err := m.Get(ctx, mf.ID); err == nil {
		a.CreatedAt, a.Pinned, a.Autostart, a.URL, a.HealthURL = prev.App.CreatedAt, prev.App.Pinned, prev.App.Autostart, prev.App.URL, prev.App.HealthURL
		row.Version, row.Previous, row.ETag, row.Release, row.CheckedAt = prev.row.Version, prev.row.Previous, prev.row.ETag, prev.row.Release, prev.row.CheckedAt
	} else if !errors.Is(err, store.ErrNotFound) {
		return Managed{}, err
	}
	if img, ok := mf.Launch.(hxapp.AppImage); ok {
		if t, err := filepath.EvalSymlinks(img.Link(m.cfg.AppsDir)); err == nil {
			_, row.Version = SplitAppImage(t)
		}
	}
	if err := m.store.RegisterApp(ctx, a, row); err != nil {
		return Managed{}, err
	}
	return m.Get(ctx, mf.ID)
}

// RegisterFile reads an hxapp.json and registers it
func (m *Manager) RegisterFile(ctx context.Context, path string) (Managed, error) {
	b, err := readSmall(path, 256<<10)
	if err != nil {
		return Managed{}, err
	}
	mf, err := hxapp.Parse(b)
	if err != nil {
		return Managed{}, fmt.Errorf("%s: %w", path, err)
	}
	return m.Register(ctx, mf, "manifest")
}

// AddOptions fill what a scan cannot know about a candidate
type AddOptions struct {
	ID app.ID
	// Repo, with Asset and Sums, makes the app updatable from GitHub releases
	Repo  string
	Asset string
	Sums  string
}

// RegisterCandidate registers what a scan found under key. An AppImage with only versioned files gets its stable
// symlink created beside them, pointing at the newest; nothing else on disk changes
func (m *Manager) RegisterCandidate(ctx context.Context, key string, o AddOptions) (Managed, []string, error) {
	rep, err := m.Scan(ctx)
	if err != nil {
		return Managed{}, nil, err
	}
	c, ok := rep.Lookup(key)
	if !ok {
		return Managed{}, nil, fmt.Errorf("the scan found no app %q", key)
	}
	if c.Registered != "" {
		return Managed{}, nil, fmt.Errorf("%s is already registered as %s", key, c.Registered)
	}
	mf, notes, err := m.manifestFor(c, o)
	if err != nil {
		return Managed{}, nil, err
	}
	if img, ok := mf.Launch.(hxapp.AppImage); ok {
		link := img.Link(m.cfg.AppsDir)
		if _, err := os.Lstat(link); errors.Is(err, os.ErrNotExist) {
			if err := os.Symlink(filepath.Base(c.Current), link); err != nil {
				return Managed{}, nil, fmt.Errorf("create %s: %w", link, err)
			}
			notes = append(notes, "created symlink "+link+" -> "+filepath.Base(c.Current))
		}
	}
	v, err := m.Register(ctx, mf, "discovered")
	return v, notes, err
}

func (m *Manager) manifestFor(c Candidate, o AddOptions) (hxapp.Manifest, []string, error) {
	mf := hxapp.Manifest{ID: c.SuggestedID, Name: c.Title, Kind: app.KindDesktop, DesktopID: c.DesktopID, Icon: c.Icon, SingleInstance: true}
	if o.ID != "" {
		mf.ID = o.ID
	}
	if mf.ID == "" {
		return mf, nil, fmt.Errorf("no id can be made from %q; pass --id", c.Key)
	}
	var notes []string
	inApps := c.AppImage != "" && filepath.Dir(c.AppImage) == filepath.Clean(m.cfg.AppsDir)
	switch {
	case c.Unit != "":
		mf.Launch = hxapp.InstalledUnit{Unit: c.Unit}
		if c.DesktopID == "" {
			mf.Kind = app.KindService
		}
	case inApps:
		name, _ := SplitAppImage(c.AppImage)
		mf.Launch = hxapp.AppImage{Name: name}
	case len(c.Command) > 0 && filepath.IsAbs(c.Command[0]):
		mf.Launch = hxapp.Command{Argv: c.Command}
	default:
		return mf, nil, fmt.Errorf("%s has no AppImage in %s, unit or command to run", c.Key, m.cfg.AppsDir)
	}
	if o.Repo != "" {
		gh := &hxapp.GitHub{Repo: o.Repo, Asset: o.Asset, Sums: o.Sums}
		if img, ok := mf.Launch.(hxapp.AppImage); ok && gh.Asset == "" {
			gh.Asset = img.Name + "-*.AppImage"
			notes = append(notes, "update asset pattern "+gh.Asset)
		}
		mf.Update = &hxapp.Update{GitHub: gh}
	}
	// Round-trip through the parser so a discovered app obeys the same rules as a shipped hxapp.json
	body, err := hxapp.Marshal(mf)
	if err != nil {
		return mf, nil, err
	}
	parsed, err := hxapp.Parse(body)
	return parsed, notes, err
}

// ErrRunning refuses to unregister an app whose unit still runs
var ErrRunning = errors.New("app is running; stop it first")

// Remove unregisters the app; its files, menu entry and units stay where they are
func (m *Manager) Remove(ctx context.Context, id app.ID) error {
	v, err := m.Get(ctx, id)
	if err != nil {
		return err
	}
	if m.cfg.Units != nil {
		st, err := m.cfg.Units.Show(ctx, v.Unit)
		if err != nil {
			return err
		}
		if len(st) == 1 && st[0].Running() {
			return fmt.Errorf("%s: %w (%s)", id, ErrRunning, v.Unit)
		}
	}
	return m.store.UnregisterApp(ctx, id)
}
