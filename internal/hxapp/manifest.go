// Package hxapp parses hxapp.json, the manifest an HX-* app ships so hx-webxd can register, run and update it;
// spec: docs/HXAPP.md, decision: .agents/notes/implemented/feature/2027-01-02-app-manager.md
package hxapp

import (
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"strings"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/rawjson"
)

// Version is the manifest format this binary reads; a newer one is refused, not guessed at
const Version = 1

var (
	appNameRE = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`)
	repoRE    = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)
	unitRE    = regexp.MustCompile(`^[A-Za-z0-9:_.@\\-]+\.service$`)
	busRE     = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)+$`)
	desktopRE = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
)

// Manifest is one parsed hxapp.json; every field is already valid
type Manifest struct {
	ID        app.ID
	Name      string
	Kind      app.Kind
	Icon      string
	DesktopID string
	Launch    Launch
	// SingleInstance: starting while an instance runs (from the menu too) does nothing
	SingleInstance bool
	// Update is nil when the app is not updated by hx-webxd
	Update *Update
	// Health is nil when running is all there is to check
	Health Health
}

// Launch is AppImage, InstalledUnit or Command
type Launch interface{ launch() }

// AppImage runs $APPS_DIR/<Name>.AppImage, the stable symlink that points at <Name>-<version>-<arch>.AppImage
type AppImage struct {
	Name string
	Args []string
}

// InstalledUnit is a user unit the app installs itself; hx-webxd starts and stops it and never edits it
type InstalledUnit struct{ Unit string }

// Command is an absolute argv run in the app's transient unit
type Command struct{ Argv []string }

func (AppImage) launch()      {}
func (InstalledUnit) launch() {}
func (Command) launch()       {}

// Link is the stable symlink path inside appsDir
func (a AppImage) Link(appsDir string) string { return path.Join(appsDir, a.Name+".AppImage") }

// Update says where new versions come from: GitHub releases, optionally installed by the app's own script
type Update struct {
	GitHub *GitHub
	Script *Script
}

// GitHub is a repo's latest release; Asset is a glob over asset names, Sums names a SHA256SUMS asset
type GitHub struct {
	Repo       string
	Asset      string
	Sums       string
	Prerelease bool
}

// Script is the app's own updater: a local file, or an asset of the release checked against its sums
type Script struct {
	Path     string
	Asset    string
	Args     []string
	Rollback []string
}

// Health is DBus, Port or Process
type Health interface{ health() }

type DBus struct{ Name string }
type Port struct{ Port int }
type Process struct{ Name string }

func (DBus) health()    {}
func (Port) health()    {}
func (Process) health() {}

// Parse reads hxapp.json bytes; unknown keys are rejected so a typo is not silently ignored
func Parse(b []byte) (Manifest, error) {
	o, err := rawjson.ParseObject(b)
	if err != nil {
		return Manifest{}, fmt.Errorf("hxapp.json: %w", err)
	}
	if err := only(o, "", "hxapp", "id", "name", "kind", "icon", "desktopId", "launch", "singleInstance", "update", "health", "$schema"); err != nil {
		return Manifest{}, err
	}
	v, ok, err := o.Int("hxapp")
	if err != nil || !ok {
		return Manifest{}, errors.New("hxapp must be the format version number")
	}
	if v < 1 || v > Version {
		return Manifest{}, fmt.Errorf("hxapp format %d is not supported; this hx-webxd reads up to %d", v, Version)
	}
	var m Manifest
	id, err := o.String("id")
	if err != nil {
		return Manifest{}, err
	}
	if m.ID, err = app.ParseID(id); err != nil {
		return Manifest{}, fmt.Errorf("id: %w", err)
	}
	for key, dst := range map[string]*string{"name": &m.Name, "icon": &m.Icon, "desktopId": &m.DesktopID} {
		s, err := o.String(key)
		if err != nil {
			return Manifest{}, err
		}
		*dst = strings.TrimSpace(s)
	}
	if m.Name == "" {
		m.Name = string(m.ID)
	}
	if m.DesktopID != "" && !desktopRE.MatchString(m.DesktopID) {
		return Manifest{}, errors.New("desktopId must be a .desktop file name without the suffix")
	}
	kind, err := o.String("kind")
	if err != nil {
		return Manifest{}, err
	}
	switch app.Kind(kind) {
	case "", app.KindDesktop:
		m.Kind = app.KindDesktop
	case app.KindService:
		m.Kind = app.KindService
	default:
		return Manifest{}, errors.New("kind must be desktop or service")
	}
	if m.SingleInstance, err = o.Bool("singleInstance"); err != nil {
		return Manifest{}, err
	}
	if m.Launch, err = parseLaunch(o); err != nil {
		return Manifest{}, err
	}
	if m.Update, err = parseUpdate(o, m.Launch); err != nil {
		return Manifest{}, err
	}
	if m.Health, err = parseHealth(o); err != nil {
		return Manifest{}, err
	}
	return m, nil
}

// only rejects keys outside the list, naming where they were found
func only(o rawjson.Object, where string, keys ...string) error {
	allowed := map[string]bool{}
	for _, k := range keys {
		allowed[k] = true
	}
	for _, k := range o.Keys() {
		if !allowed[k] {
			return fmt.Errorf("unknown key %s%s", where, k)
		}
	}
	return nil
}

// oneOf returns the single key present in o out of keys, so a launch or health names exactly one variant
func oneOf(o rawjson.Object, where string, keys ...string) (string, error) {
	if err := only(o, where+".", keys...); err != nil {
		return "", err
	}
	found := ""
	for _, k := range keys {
		if o.Has(k) {
			if found != "" {
				return "", fmt.Errorf("%s must name one of %s, not both %s and %s", where, strings.Join(keys, ", "), found, k)
			}
			found = k
		}
	}
	if found == "" {
		return "", fmt.Errorf("%s must name one of %s", where, strings.Join(keys, ", "))
	}
	return found, nil
}

func stringList(raw json.RawMessage, where string) ([]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var out []string
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("%s must be an array of strings", where)
	}
	return out, nil
}

func parseLaunch(o rawjson.Object) (Launch, error) {
	l, err := o.Object("launch")
	if err != nil || l == nil {
		return nil, errors.New("launch must be an object naming appimage, unit or command")
	}
	which, err := oneOf(l, "launch", "appimage", "unit", "command")
	if err != nil {
		return nil, err
	}
	switch which {
	case "appimage":
		a, err := l.Object("appimage")
		if err != nil || a == nil {
			return nil, errors.New("launch.appimage must be an object")
		}
		if err := only(a, "launch.appimage.", "name", "args"); err != nil {
			return nil, err
		}
		name, _ := a.String("name")
		if !appNameRE.MatchString(name) {
			return nil, errors.New("launch.appimage.name must be the AppImage's base name, such as HX-MiteMite")
		}
		args, err := stringList(a["args"], "launch.appimage.args")
		return AppImage{Name: name, Args: args}, err
	case "unit":
		u, err := l.String("unit")
		if err != nil || !unitRE.MatchString(u) {
			return nil, errors.New("launch.unit must be a .service unit name")
		}
		return InstalledUnit{Unit: u}, nil
	}
	argv, err := stringList(l["command"], "launch.command")
	if err != nil {
		return nil, err
	}
	if len(argv) == 0 || !strings.HasPrefix(argv[0], "/") {
		return nil, errors.New("launch.command[0] must be an absolute path")
	}
	return Command{Argv: argv}, nil
}

func parseUpdate(o rawjson.Object, l Launch) (*Update, error) {
	u, err := o.Object("update")
	if err != nil {
		return nil, errors.New("update must be an object")
	}
	if u == nil {
		return nil, nil
	}
	if err := only(u, "update.", "github", "script"); err != nil {
		return nil, err
	}
	var out Update
	if g, err := u.Object("github"); err != nil {
		return nil, errors.New("update.github must be an object")
	} else if g != nil {
		if out.GitHub, err = parseGitHub(g); err != nil {
			return nil, err
		}
	}
	if s, err := u.Object("script"); err != nil {
		return nil, errors.New("update.script must be an object")
	} else if s != nil {
		if out.Script, err = parseScript(s, out.GitHub); err != nil {
			return nil, err
		}
	}
	if out.GitHub == nil && out.Script == nil {
		return nil, errors.New("update must name github, script or both")
	}
	if _, isImage := l.(AppImage); out.Script == nil && (!isImage || out.GitHub.Asset == "") {
		return nil, errors.New("update without a script needs launch.appimage and update.github.asset, since hx-webxd installs the AppImage itself")
	}
	return &out, nil
}

func parseGitHub(g rawjson.Object) (*GitHub, error) {
	if err := only(g, "update.github.", "repo", "asset", "sums", "prerelease"); err != nil {
		return nil, err
	}
	var out GitHub
	out.Repo, _ = g.String("repo")
	if !repoRE.MatchString(out.Repo) {
		return nil, errors.New("update.github.repo must be owner/name")
	}
	out.Asset, _ = g.String("asset")
	if out.Asset != "" {
		if _, err := path.Match(out.Asset, ""); err != nil || strings.Contains(out.Asset, "/") {
			return nil, errors.New("update.github.asset must be a glob over asset names, such as HX-MiteMite-*-x86_64.AppImage")
		}
	}
	out.Sums, _ = g.String("sums")
	if strings.ContainsAny(out.Sums, "/*?[") {
		return nil, errors.New("update.github.sums must be an asset name, such as SHA256SUMS")
	}
	var err error
	if out.Prerelease, err = g.Bool("prerelease"); err != nil {
		return nil, err
	}
	return &out, nil
}

func parseScript(s rawjson.Object, gh *GitHub) (*Script, error) {
	if err := only(s, "update.script.", "path", "asset", "args", "rollback"); err != nil {
		return nil, err
	}
	var out Script
	out.Path, _ = s.String("path")
	out.Asset, _ = s.String("asset")
	switch {
	case (out.Path == "") == (out.Asset == ""):
		return nil, errors.New("update.script must name one of path or asset")
	case out.Path != "" && !strings.HasPrefix(out.Path, "/") && !strings.HasPrefix(out.Path, "~/"):
		return nil, errors.New("update.script.path must be absolute or start with ~/")
	case out.Asset != "" && (gh == nil || gh.Sums == "" || strings.ContainsAny(out.Asset, "/*?[")):
		// A script fetched from the network runs with the owner's rights, so it must match the release's checksums
		return nil, errors.New("update.script.asset needs update.github with sums, and must be a plain asset name")
	}
	var err error
	if out.Args, err = stringList(s["args"], "update.script.args"); err != nil {
		return nil, err
	}
	if out.Rollback, err = stringList(s["rollback"], "update.script.rollback"); err != nil {
		return nil, err
	}
	return &out, nil
}

func parseHealth(o rawjson.Object) (Health, error) {
	h, err := o.Object("health")
	if err != nil {
		return nil, errors.New("health must be an object")
	}
	if h == nil {
		return nil, nil
	}
	which, err := oneOf(h, "health", "dbus", "port", "process")
	if err != nil {
		return nil, err
	}
	switch which {
	case "dbus":
		n, _ := h.String("dbus")
		if !busRE.MatchString(n) {
			return nil, errors.New("health.dbus must be a well-known bus name, such as org.hx.Tokei1")
		}
		return DBus{Name: n}, nil
	case "port":
		p, ok, err := h.Int("port")
		if err != nil || !ok || p < 1 || p > 65535 {
			return nil, errors.New("health.port must be a port number")
		}
		return Port{Port: int(p)}, nil
	}
	n, _ := h.String("process")
	if n == "" || strings.Contains(n, "/") || len(n) > 15 {
		return nil, errors.New("health.process must be a process name (comm, at most 15 characters)")
	}
	return Process{Name: n}, nil
}
