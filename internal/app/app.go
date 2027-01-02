// Package app is one HX-* desktop app or launcher-managed service, run by its own systemd --user unit
package app

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
)

var idRE = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{0,62}$`)

// ID is a lowercase slug; the transient unit is hx-app-<id>.service
type ID string

// ParseID rejects the svc- prefix, which belongs to panel services' units
func ParseID(s string) (ID, error) {
	if !idRE.MatchString(s) {
		return "", errors.New("id must be lowercase letters, digits, dot and dash, starting with a letter or digit")
	}
	if strings.HasPrefix(s, "svc-") {
		return "", errors.New("id must not start with svc-")
	}
	return ID(s), nil
}

type Kind string

const (
	KindService Kind = "service"
	KindDesktop Kind = "desktop"
)

// App is a launcher declaration from data/apps.json
type App struct {
	ID    ID
	Title string
	Kind  Kind
	// Runner is Transient or Unit
	Runner Runner
	// DesktopID is the desktop entry id whose menu-launched instances count as running
	DesktopID string
	Icon      string
	URL       string
	HealthURL string
	Pinned    bool
	// Autostart starts the app once per host boot
	Autostart bool
	CreatedAt time.Time
	UpdatedAt time.Time
	Extra     json.RawMessage
}

var knownKeys = []string{"id", "title", "kind", "runner", "desktopId", "icon", "url", "health", "pinned", "autostart", "createdAt", "updatedAt"}

// Parse reads one data/apps.json entry the way parseAppSpec did
func Parse(o rawjson.Object) (App, error) {
	var a App
	rawID, err := o.String("id")
	if err != nil {
		return App{}, err
	}
	if a.ID, err = ParseID(rawID); err != nil {
		return App{}, err
	}
	kind, err := o.String("kind")
	if err != nil {
		return App{}, err
	}
	a.Kind = KindService
	if Kind(kind) == KindDesktop {
		a.Kind = KindDesktop
	}
	runner, err := o.Object("runner")
	if err != nil {
		return App{}, err
	}
	if runner == nil {
		return App{}, errors.New("runner is missing")
	}
	if a.Runner, err = ParseRunner(runner, a.Kind); err != nil {
		return App{}, err
	}
	for key, dst := range map[string]*string{"title": &a.Title, "desktopId": &a.DesktopID, "icon": &a.Icon, "url": &a.URL} {
		v, err := o.String(key)
		if err != nil {
			return App{}, err
		}
		*dst = strings.TrimSpace(v)
	}
	if a.Title == "" {
		a.Title = string(a.ID)
	}
	if a.URL != "" && !isHTTP(a.URL) {
		return App{}, errors.New("url must be an http(s) address")
	}
	health, err := o.Object("health")
	if err != nil {
		return App{}, err
	}
	if health != nil {
		u, err := health.String("url")
		if err != nil {
			return App{}, errors.New("health.url must be a string")
		}
		a.HealthURL = strings.TrimSpace(u)
		if a.HealthURL != "" && !isHTTP(a.HealthURL) {
			return App{}, errors.New("health.url must be an http(s) address")
		}
	}
	if a.Pinned, err = o.Bool("pinned"); err != nil {
		return App{}, err
	}
	if a.Autostart, err = o.Bool("autostart"); err != nil {
		return App{}, err
	}
	created, _, err := o.Int("createdAt")
	if err != nil {
		return App{}, err
	}
	updated, _, err := o.Int("updatedAt")
	if err != nil {
		return App{}, err
	}
	a.CreatedAt, a.UpdatedAt = time.UnixMilli(created), time.UnixMilli(updated)
	a.Extra = o.Extra(knownKeys...)
	return a, nil
}

func isHTTP(u string) bool {
	return strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://")
}
