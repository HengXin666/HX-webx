// Package lifecycle is hx-webxd's own lifecycle: install layout, unit files, quit marker, upgrade and rollback;
// see .agents/notes/implemented/architecture/2027-01-02-daemon-lifecycle.md
package lifecycle

import (
	"os"
	"path/filepath"
)

// Unit names the installer writes; managed services and apps have their own units and are never named here
const (
	UnitService = "hx-webxd.service"
	UnitSocket  = "hx-webx.socket"
	UnitSafe    = "hx-webxd-safe.service"
	UnitRecover = "hx-webxd-recover.service"
	Binary      = "hx-webxd"
)

// Paths is where one installation lives
type Paths struct {
	// Root holds versions/<v>/, current and previous
	Root string
	// DataDir holds the database and its snapshots
	DataDir string
	// StateDir holds the quit marker, the upgrade record and the lifecycle spool
	StateDir string
	// UnitDir is the systemd --user unit directory
	UnitDir string
}

func xdg(env, fallback string) string {
	if d := os.Getenv(env); d != "" {
		return d
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, fallback)
}

// DefaultPaths follows XDG; nothing lands in the home directory itself
func DefaultPaths() Paths {
	home, _ := os.UserHomeDir()
	return Paths{
		Root:     filepath.Join(home, ".local", "lib", "hx-webx"),
		DataDir:  filepath.Join(xdg("XDG_DATA_HOME", ".local/share"), "hx-webx"),
		StateDir: filepath.Join(xdg("XDG_STATE_HOME", ".local/state"), "hx-webx"),
		UnitDir:  filepath.Join(xdg("XDG_CONFIG_HOME", ".config"), "systemd", "user"),
	}
}

func (p Paths) Versions() string        { return filepath.Join(p.Root, "versions") }
func (p Paths) Version(v string) string { return filepath.Join(p.Versions(), v) }
func (p Paths) Current() string         { return filepath.Join(p.Root, "current") }
func (p Paths) Previous() string        { return filepath.Join(p.Root, "previous") }
func (p Paths) StopMarker() string      { return filepath.Join(p.StateDir, "stopped") }
func (p Paths) SafeMarker() string      { return filepath.Join(p.StateDir, "safe-mode") }
func (p Paths) UpgradeRecord() string   { return filepath.Join(p.StateDir, "upgrade.json") }
func (p Paths) Spool() string           { return filepath.Join(p.StateDir, "lifecycle.jsonl") }
func (p Paths) lockFile() string        { return filepath.Join(p.StateDir, "upgrade.lock") }
func (p Paths) CurrentBinary() string   { return filepath.Join(p.Current(), Binary) }

// linkVersion is the version directory a current or previous link points at, or "" when there is none
func linkVersion(link string) string {
	target, err := os.Readlink(link)
	if err != nil {
		return ""
	}
	return filepath.Base(target)
}
