package hxapp

import (
	"encoding/json"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
)

type wire struct {
	HXApp          int            `json:"hxapp"`
	ID             string         `json:"id"`
	Name           string         `json:"name,omitempty"`
	Kind           string         `json:"kind,omitempty"`
	Icon           string         `json:"icon,omitempty"`
	DesktopID      string         `json:"desktopId,omitempty"`
	Launch         map[string]any `json:"launch"`
	SingleInstance bool           `json:"singleInstance,omitempty"`
	Update         *wireUpdate    `json:"update,omitempty"`
	Health         map[string]any `json:"health,omitempty"`
}

type wireUpdate struct {
	GitHub *wireGitHub `json:"github,omitempty"`
	Script *wireScript `json:"script,omitempty"`
}

type wireGitHub struct {
	Repo       string `json:"repo"`
	Asset      string `json:"asset,omitempty"`
	Sums       string `json:"sums,omitempty"`
	Prerelease bool   `json:"prerelease,omitempty"`
}

type wireScript struct {
	Path     string   `json:"path,omitempty"`
	Asset    string   `json:"asset,omitempty"`
	Args     []string `json:"args,omitempty"`
	Rollback []string `json:"rollback,omitempty"`
}

// Marshal writes the manifest as hxapp.json; Parse reads it back unchanged
func Marshal(m Manifest) ([]byte, error) {
	w := wire{HXApp: Version, ID: string(m.ID), Name: m.Name, Kind: string(m.Kind), Icon: m.Icon, DesktopID: m.DesktopID, SingleInstance: m.SingleInstance}
	switch l := m.Launch.(type) {
	case AppImage:
		a := map[string]any{"name": l.Name}
		if len(l.Args) > 0 {
			a["args"] = l.Args
		}
		w.Launch = map[string]any{"appimage": a}
	case InstalledUnit:
		w.Launch = map[string]any{"unit": l.Unit}
	case Command:
		w.Launch = map[string]any{"command": l.Argv}
	}
	if u := m.Update; u != nil {
		w.Update = &wireUpdate{}
		if g := u.GitHub; g != nil {
			w.Update.GitHub = &wireGitHub{Repo: g.Repo, Asset: g.Asset, Sums: g.Sums, Prerelease: g.Prerelease}
		}
		if s := u.Script; s != nil {
			w.Update.Script = &wireScript{Path: s.Path, Asset: s.Asset, Args: s.Args, Rollback: s.Rollback}
		}
	}
	switch h := m.Health.(type) {
	case DBus:
		w.Health = map[string]any{"dbus": h.Name}
	case Port:
		w.Health = map[string]any{"port": h.Port}
	case Process:
		w.Health = map[string]any{"process": h.Name}
	}
	return json.MarshalIndent(w, "", "  ")
}

// App is the launcher declaration the manifest registers: an AppImage or command gets a transient unit, an installed unit is driven as is
func (m Manifest) App(appsDir string, now time.Time) app.App {
	a := app.App{ID: m.ID, Title: m.Name, Kind: m.Kind, DesktopID: m.DesktopID, Icon: m.Icon, CreatedAt: now, UpdatedAt: now}
	restart := app.RestartNo
	if m.Kind == app.KindService {
		restart = app.RestartOnFailure
	}
	switch l := m.Launch.(type) {
	case AppImage:
		a.Runner = app.Transient{Exec: append([]string{l.Link(appsDir)}, l.Args...), Restart: restart, RestartSec: 2}
	case Command:
		a.Runner = app.Transient{Exec: l.Argv, Restart: restart, RestartSec: 2}
	case InstalledUnit:
		a.Runner = app.Unit{Unit: l.Unit}
	}
	return a
}
