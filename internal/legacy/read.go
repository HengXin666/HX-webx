package legacy

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/group"
	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/rawjson"
	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/service"
)

// derived files hold state the daemon rebuilds from systemd and probes; importing them would resurrect stale pids
var derived = []string{"runtime.json", "launcher-state.json", "resources.json"}

// Read parses every state file the Node panel kept in dir; it only reads
func Read(dir string) (Report, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return Report{}, fmt.Errorf("read old data dir: %w", err)
	}
	var r Report
	add := func(o *Outcome) *Outcome { r.Outcomes = append(r.Outcomes, o); return o }

	ledger := readLedger(dir)
	services, critical := readRegistry(dir, add)
	groups, autostartGroups := readGroups(dir, add)
	r.Batch.Services, r.Batch.Groups = services, groups
	r.Batch.Apps = readApps(dir, add)
	r.Batch.Notify = readNotify(dir, add)
	r.Batch.Credentials = readCredentials(dir, add)
	r.Batch.Auth = readAuth(dir, add)
	readReminders(dir, add)
	r.Batch.Events = readEvents(dir, add)
	for _, name := range derived {
		if exists(filepath.Join(dir, name)) {
			add(&Outcome{File: name, Skipped: 1, Note: "derived state, rebuilt at runtime"})
		}
	}
	if !ledger["pinned-v1"] && len(r.Batch.Services) > 0 {
		n := derivePinned(dir, r.Batch.Services, critical, groups, autostartGroups)
		add(&Outcome{File: "migrations.json", Note: fmt.Sprintf("pinned-v1 not applied yet; derived pinned for %d services", n)})
	}
	r.Unread = unread(entries)
	return r, nil
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// loadObject reads a top-level JSON object; ok is false when the file is absent
func loadObject(path string) (o rawjson.Object, ok bool, err error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, true, errors.New("cannot read file")
	}
	o, err = rawjson.ParseObject(b)
	if err != nil {
		return nil, true, errors.New("not valid JSON with an object at the top")
	}
	return o, true, nil
}

// version reads a version member; absent is 0
func version(o rawjson.Object, key string, known int) error {
	v, _, err := o.Int(key)
	if err != nil || v < 0 {
		return fmt.Errorf("%s is not a version number", key)
	}
	if int(v) > known {
		return fmt.Errorf("%s is %d, this importer knows up to %d", key, v, known)
	}
	return nil
}

func readRegistry(dir string, add func(*Outcome) *Outcome) ([]service.Service, map[service.Name]*bool) {
	o, ok, err := loadObject(filepath.Join(dir, "registry.json"))
	if !ok {
		return nil, nil
	}
	out := add(&Outcome{File: "registry.json"})
	if err == nil {
		err = version(o, "version", 1)
	}
	var items []json.RawMessage
	if err == nil {
		items, err = o.Array("services")
	}
	if err != nil {
		out.FileError = err.Error()
		return nil, nil
	}
	byName := map[service.Name]service.Service{}
	critical := map[service.Name]*bool{}
	var order []service.Name
	for i, raw := range items {
		eo, err := rawjson.ParseObject(raw)
		if err != nil {
			out.reject("services[%d]: not an object", i)
			continue
		}
		s, legacy, err := service.Parse(eo)
		if err != nil {
			out.reject("services[%d]%s: %v", i, label(eo, "name"), err)
			continue
		}
		if _, dup := byName[s.Name]; dup {
			out.Skipped++
			out.Reasons = append(out.Reasons, fmt.Sprintf("services[%d] %q: duplicate name, the later entry wins as it did in Node", i, s.Name))
		} else {
			order = append(order, s.Name)
		}
		byName[s.Name], critical[s.Name] = s, legacy.Critical
	}
	services := make([]service.Service, 0, len(order))
	for _, n := range order {
		services = append(services, byName[n])
	}
	out.Imported = len(services)
	return services, critical
}

func readGroups(dir string, add func(*Outcome) *Outcome) ([]group.Group, map[service.Name]bool) {
	o, ok, err := loadObject(filepath.Join(dir, "groups.json"))
	if !ok {
		return nil, nil
	}
	out := add(&Outcome{File: "groups.json"})
	if err == nil {
		err = version(o, "version", 1)
	}
	var items []json.RawMessage
	if err == nil {
		items, err = o.Array("groups")
	}
	if err != nil {
		out.FileError = err.Error()
		return nil, nil
	}
	var groups []group.Group
	autostart := map[service.Name]bool{}
	seen := map[service.Name]int{}
	for i, raw := range items {
		eo, err := rawjson.ParseObject(raw)
		if err != nil {
			out.reject("groups[%d]: not an object", i)
			continue
		}
		g, legacy, err := group.Parse(eo)
		if err != nil {
			out.reject("groups[%d]%s: %v", i, label(eo, "name"), err)
			continue
		}
		if legacy.Autostart {
			autostart[g.Name] = true
		}
		if at, dup := seen[g.Name]; dup {
			out.Skipped++
			groups[at] = g
			continue
		}
		seen[g.Name] = len(groups)
		groups = append(groups, g)
	}
	out.Imported = len(groups)
	return groups, autostart
}

func readApps(dir string, add func(*Outcome) *Outcome) []app.App {
	path := filepath.Join(dir, "apps.json")
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	out := add(&Outcome{File: "apps.json"})
	var items, rejected []json.RawMessage
	if err == nil {
		items, rejected, err = parseApps(b)
	}
	if err != nil {
		out.FileError = err.Error()
		return nil
	}
	var apps []app.App
	seen := map[app.ID]int{}
	for i, raw := range items {
		eo, err := rawjson.ParseObject(raw)
		if err != nil {
			out.reject("apps[%d]: not an object", i)
			continue
		}
		a, err := app.Parse(eo)
		if err != nil {
			out.reject("apps[%d]%s: %v", i, label(eo, "id"), err)
			continue
		}
		if at, dup := seen[a.ID]; dup {
			out.Skipped++
			apps[at] = a
			continue
		}
		seen[a.ID] = len(apps)
		apps = append(apps, a)
	}
	for i := range rejected {
		out.reject("rejected[%d]: already rejected by the Node panel", i)
	}
	out.Imported = len(apps)
	return apps
}

// parseApps accepts version 0, a bare array, and version 1, an object with apps and the entries Node could not parse
func parseApps(b []byte) (items, rejected []json.RawMessage, err error) {
	if strings.HasPrefix(strings.TrimSpace(string(b)), "[") {
		if json.Unmarshal(b, &items) != nil {
			return nil, nil, errors.New("not valid JSON")
		}
		return items, nil, nil
	}
	o, err := rawjson.ParseObject(b)
	if err != nil {
		return nil, nil, errors.New("not valid JSON with an object or array at the top")
	}
	if err := version(o, "schemaVersion", 1); err != nil {
		return nil, nil, err
	}
	if items, err = o.Array("apps"); err != nil {
		return nil, nil, err
	}
	rejected, err = o.Array("rejected")
	return items, rejected, err
}

func readNotify(dir string, add func(*Outcome) *Outcome) *notify.Config {
	o, ok, err := loadObject(filepath.Join(dir, "notify.json"))
	if !ok {
		return nil
	}
	out := add(&Outcome{File: "notify.json"})
	var c notify.Config
	if err == nil {
		c, err = notify.Parse(o)
	}
	if err != nil {
		out.FileError = err.Error()
		return nil
	}
	out.Imported = 1
	return &c
}

func readCredentials(dir string, add func(*Outcome) *Outcome) map[service.Name]secret.Credential {
	o, ok, err := loadObject(filepath.Join(dir, "credentials.json"))
	if !ok {
		return nil
	}
	out := add(&Outcome{File: "credentials.json"})
	if err != nil {
		out.FileError = err.Error()
		return nil
	}
	creds := map[service.Name]secret.Credential{}
	for _, key := range o.Keys() {
		name, err := service.ParseName(key)
		if err != nil {
			out.reject("an entry with an invalid service name")
			continue
		}
		c, err := secret.ParseCredential(o[key])
		if err != nil {
			out.reject("%q: %v", name, err)
			continue
		}
		creds[name] = c
	}
	out.Imported = len(creds)
	return creds
}

func readAuth(dir string, add func(*Outcome) *Outcome) *secret.Auth {
	o, ok, err := loadObject(filepath.Join(dir, "auth.json"))
	if !ok {
		return nil
	}
	out := add(&Outcome{File: "auth.json"})
	var a secret.Auth
	if err == nil {
		a, err = secret.ParseAuth(o)
	}
	if err != nil {
		out.FileError = err.Error()
		return nil
	}
	out.Imported = 1
	return &a
}

// readReminders only counts: reminders moved to HX-Island
func readReminders(dir string, add func(*Outcome) *Outcome) {
	o, ok, err := loadObject(filepath.Join(dir, "reminders.json"))
	if !ok {
		return
	}
	out := add(&Outcome{File: "reminders.json", Note: "reminders moved to HX-Island, not imported"})
	if items, aerr := o.Array("reminders"); err == nil && aerr == nil {
		out.Skipped = len(items)
	}
}

func label(o rawjson.Object, key string) string {
	if s, err := o.String(key); err == nil && s != "" && len(s) <= 64 {
		return fmt.Sprintf(" %q", s)
	}
	return ""
}

func unread(entries []os.DirEntry) []string {
	known := map[string]bool{"registry.json": true, "groups.json": true, "apps.json": true, "notify.json": true,
		"credentials.json": true, "auth.json": true, "reminders.json": true, "migrations.json": true, "ops": true,
		"autostart-plan.json": true, "autostart.json": true}
	for _, d := range derived {
		known[d] = true
	}
	var out []string
	for _, e := range entries {
		if !known[e.Name()] {
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out
}
