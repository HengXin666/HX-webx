// Package appmgr finds, registers and updates the owner's HX-* apps; the service behind `hx-webxd app` and the HTTP API.
// Decision: .agents/notes/implemented/feature/2027-01-02-app-manager.md
package appmgr

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/units"
)

// Units is what the manager asks systemd: loaded hx-* units for the scan, a unit's state and a restart after an update
type Units interface {
	units.Lister
	Show(ctx context.Context, names ...string) ([]units.Status, error)
	Restart(ctx context.Context, unit string) error
}

// Store is the part of store.Store the manager reads and writes
type Store interface {
	Apps(ctx context.Context) ([]app.App, error)
	ManagedApps(ctx context.Context) ([]store.Managed, error)
	RegisterApp(ctx context.Context, a app.App, m store.Managed) error
	PutManaged(ctx context.Context, m store.Managed) error
	UnregisterApp(ctx context.Context, id app.ID) error
}

// Config points the manager at one home tree; zero fields follow XDG from Home
type Config struct {
	Home       string
	AppsDir    string
	DataHome   string
	ConfigHome string
	// ProcRoot is /proc unless a test gives a fake one
	ProcRoot string
	// PathDirs are searched for a bare Exec name, such as hx-mitemite
	PathDirs []string
	// Units may be nil: the scan then skips loaded units and an update never restarts
	Units  Units
	GitHub GitHubConfig
	// KeepOld is how many builds per app in the .old dir are not reported stale
	KeepOld int
	Now     func() time.Time
}

// GitHubConfig: API is https://api.github.com unless a test or a mirror says otherwise; Token is optional
type GitHubConfig struct {
	API    string
	Token  string
	Client *http.Client
}

// Manager is safe for one caller at a time; the daemon serializes calls per app
type Manager struct {
	cfg   Config
	store Store
}

// ConfigFromEnv fills Config from HOME, XDG_*, APPS_DIR and HX_WEBX_GITHUB_API / HX_WEBX_GITHUB_TOKEN (GITHUB_TOKEN as fallback)
func ConfigFromEnv() (Config, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Config{}, err
	}
	c := Config{Home: home, AppsDir: os.Getenv("APPS_DIR"), DataHome: os.Getenv("XDG_DATA_HOME"), ConfigHome: os.Getenv("XDG_CONFIG_HOME")}
	c.GitHub.API = os.Getenv("HX_WEBX_GITHUB_API")
	c.GitHub.Token = os.Getenv("HX_WEBX_GITHUB_TOKEN")
	if c.GitHub.Token == "" {
		c.GitHub.Token = os.Getenv("GITHUB_TOKEN")
	}
	return c, nil
}

// New checks the config and fills its defaults
func New(cfg Config, st Store) (*Manager, error) {
	if cfg.Home == "" || !filepath.IsAbs(cfg.Home) {
		return nil, errors.New("appmgr: Home must be an absolute path")
	}
	def := func(p *string, v string) {
		if *p == "" {
			*p = v
		}
	}
	def(&cfg.AppsDir, filepath.Join(cfg.Home, "Apps"))
	def(&cfg.DataHome, filepath.Join(cfg.Home, ".local", "share"))
	def(&cfg.ConfigHome, filepath.Join(cfg.Home, ".config"))
	def(&cfg.ProcRoot, "/proc")
	def(&cfg.GitHub.API, "https://api.github.com")
	if cfg.PathDirs == nil {
		cfg.PathDirs = []string{filepath.Join(cfg.Home, ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin"}
	}
	if cfg.KeepOld <= 0 {
		cfg.KeepOld = 3
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.GitHub.Client == nil {
		cfg.GitHub.Client = &http.Client{Timeout: requestTimeout}
	}
	return &Manager{cfg: cfg, store: st}, nil
}

// OldDir is where replaced builds go, the same dir HX-UI-Qt's hx-appimage-install.sh uses
func (m *Manager) OldDir() string { return filepath.Join(m.cfg.AppsDir, ".old") }

// TrashDir is the freedesktop home trash, so the owner restores a trashed file from the file manager
func (m *Manager) TrashDir() string { return filepath.Join(m.cfg.DataHome, "Trash") }
