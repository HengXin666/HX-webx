package appmgr

import (
	"context"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/hxapp"
)

// Candidate is one app as the scan pieced it together from its files, menu entries, units and processes
type Candidate struct {
	Key         string `json:"key"`
	Title       string `json:"title"`
	SuggestedID app.ID `json:"suggestedId"`
	// Registered is the id it is registered under, empty when it is not
	Registered app.ID `json:"registered,omitempty"`
	// AppImage is the stable path to run (the symlink when there is one) and Current the build it resolves to
	AppImage  string   `json:"appImage,omitempty"`
	Current   string   `json:"current,omitempty"`
	Version   string   `json:"version,omitempty"`
	DesktopID string   `json:"desktopId,omitempty"`
	Icon      string   `json:"icon,omitempty"`
	Unit      string   `json:"unit,omitempty"`
	Command   []string `json:"command,omitempty"`
	Running   bool     `json:"running"`
	Sources   []Source `json:"sources"`
}

// FindingKind names a tidy problem
type FindingKind string

const (
	Unregistered FindingKind = "unregistered"
	Duplicate    FindingKind = "duplicate"
	Stale        FindingKind = "stale"
	OrphanMenu   FindingKind = "orphan-menu"
	OrphanUnit   FindingKind = "orphan-unit"
	BrokenLink   FindingKind = "broken-link"
)

// Finding is one thing to tidy; Trash lists the files `app trash` accepts for it, empty when only the owner can act
type Finding struct {
	Kind   FindingKind `json:"kind"`
	App    string      `json:"app"`
	Reason string      `json:"reason"`
	Paths  []string    `json:"paths"`
	Trash  []string    `json:"trash,omitempty"`
	Bytes  int64       `json:"bytes,omitempty"`
}

// Report is what a scan found; building it changes nothing on disk
type Report struct {
	Candidates []Candidate `json:"candidates"`
	Findings   []Finding   `json:"findings"`
	Warnings   []string    `json:"warnings,omitempty"`
}

// Scan reads the home tree, systemd and /proc and classifies what it finds; it never writes, moves or deletes
func (m *Manager) Scan(ctx context.Context) (Report, error) {
	var rep Report
	var all []Source
	all = append(all, m.appImages(m.cfg.AppsDir, SrcAppImage)...)
	all = append(all, m.appImages(m.OldDir(), SrcOld)...)
	desks, unitFiles := m.desktops(), m.unitFiles()
	// A menu entry and a unit running the same command are one app, as with HX-Island
	for i := range unitFiles {
		for _, d := range desks {
			if unitFiles[i].Target != "" && d.Target == unitFiles[i].Target && strings.Join(d.argv[1:], " ") == strings.Join(unitFiles[i].argv[1:], " ") {
				unitFiles[i].key = d.key
			}
		}
	}
	all = append(all, desks...)
	all = append(all, unitFiles...)
	loaded, warn := m.loadedUnits(ctx)
	if warn != "" {
		rep.Warnings = append(rep.Warnings, warn)
	}
	fileKey := map[string]string{}
	for _, s := range unitFiles {
		fileKey[filepath.Base(s.Path)] = s.key
	}
	for i := range loaded {
		if k, ok := fileKey[loaded[i].Path]; ok {
			loaded[i].key = k
		}
	}
	all = append(all, loaded...)
	all = append(all, m.processes()...)

	regs, err := m.registeredKeys(ctx)
	if err != nil {
		return Report{}, err
	}
	for _, s := range loaded {
		if id, ok := strings.CutPrefix(strings.TrimSuffix(s.Path, ".service"), "hx-app-"); ok {
			regs.units[s.Path] = regs.byKey[baseKey(id)]
		}
	}
	groups := map[string][]Source{}
	var keys []string
	for _, s := range all {
		if _, ok := groups[s.key]; !ok {
			keys = append(keys, s.key)
		}
		groups[s.key] = append(groups[s.key], s)
	}
	sort.Strings(keys)
	for _, k := range keys {
		c := m.candidate(k, groups[k], regs)
		rep.Candidates = append(rep.Candidates, c)
		rep.Findings = append(rep.Findings, m.findings(c, regs)...)
	}
	return rep, nil
}

type registered struct {
	byKey map[string]app.ID
	// units maps a loaded transient unit to its app, empty when no app claims it
	units map[string]app.ID
}

// registeredKeys maps every name a registered app is known by onto its id
func (m *Manager) registeredKeys(ctx context.Context) (registered, error) {
	r := registered{byKey: map[string]app.ID{}, units: map[string]app.ID{}}
	if m.store == nil {
		return r, nil
	}
	apps, err := m.store.Apps(ctx)
	if err != nil {
		return r, err
	}
	managed, err := m.store.ManagedApps(ctx)
	if err != nil {
		return r, err
	}
	for _, a := range apps {
		r.byKey[baseKey(string(a.ID))] = a.ID
		if a.DesktopID != "" {
			r.byKey[baseKey(a.DesktopID)] = a.ID
		}
		switch run := a.Runner.(type) {
		case app.Unit:
			r.byKey[baseKey(run.Unit)] = a.ID
		case app.Transient:
			if isAppImage(run.Exec[0]) {
				name, _ := SplitAppImage(run.Exec[0])
				r.byKey[baseKey(name)] = a.ID
			}
		}
	}
	for _, mg := range managed {
		if mf, err := hxapp.Parse(mg.Manifest); err == nil {
			if img, ok := mf.Launch.(hxapp.AppImage); ok {
				r.byKey[baseKey(img.Name)] = mg.ID
			}
		}
	}
	return r, nil
}

func (m *Manager) candidate(key string, srcs []Source, regs registered) Candidate {
	c := Candidate{Key: key, Registered: regs.byKey[key], Sources: srcs}
	if id, err := app.ParseID(strings.Trim(key, ".-")); err == nil {
		c.SuggestedID = id
	}
	var newest *Source
	for i := range srcs {
		s := &srcs[i]
		switch s.Kind {
		case SrcAppImage:
			if s.Link && !s.Missing {
				c.AppImage, c.Current, c.Version = s.Path, s.Target, s.Version
			} else if !s.Link && (newest == nil || CompareVersions(s.Version, newest.Version) > 0 ||
				(s.Version == newest.Version && s.ModTime.After(newest.ModTime))) {
				newest = s
			}
			if c.Title == "" {
				c.Title, _ = SplitAppImage(s.Path)
			}
		case SrcDesktop:
			if c.DesktopID == "" && !s.Missing {
				c.DesktopID = strings.TrimSuffix(filepath.Base(s.Path), ".desktop")
				c.Title, c.Icon = s.Title, s.Icon
				if !isAppImage(s.Target) {
					c.Command = append([]string{s.Target}, s.argv[1:]...)
				}
			}
		case SrcUnitFile:
			if c.Unit == "" && !s.Missing {
				c.Unit = filepath.Base(s.Path)
			}
		case SrcLoaded:
			if s.Active != "failed" {
				c.Running = true
			}
		case SrcProcess:
			c.Running = true
		}
	}
	if c.AppImage == "" && newest != nil {
		c.AppImage, c.Current, c.Version = newest.Path, newest.Path, newest.Version
	}
	if c.Title == "" {
		for _, s := range srcs {
			if s.Title != "" {
				c.Title = s.Title
				break
			}
		}
	}
	if c.Title == "" {
		c.Title = key
	}
	return c
}

// findings classifies one candidate; only files a finding names under Trash may ever be moved to the trash
func (m *Manager) findings(c Candidate, regs registered) []Finding {
	var out []Finding
	var images, olds, desks []Source
	live := false
	for _, s := range c.Sources {
		switch s.Kind {
		case SrcAppImage:
			if s.Missing {
				out = append(out, Finding{Kind: BrokenLink, App: c.Key, Reason: "symlink points at " + s.Target + ", which does not exist", Paths: []string{s.Path}, Trash: []string{s.Path}})
				continue
			}
			live = true
			if !s.Link {
				images = append(images, s)
			}
		case SrcOld:
			if !s.Link {
				olds = append(olds, s)
			}
		case SrcDesktop:
			if s.Missing {
				out = append(out, Finding{Kind: OrphanMenu, App: c.Key, Reason: "menu entry runs " + s.Target + ", which does not exist", Paths: []string{s.Path}, Trash: []string{s.Path}})
				continue
			}
			live = true
			desks = append(desks, s)
		case SrcUnitFile:
			if s.Missing {
				out = append(out, Finding{Kind: OrphanUnit, App: c.Key, Reason: "unit runs " + s.Target + ", which does not exist; disable it before trashing the file", Paths: []string{s.Path}, Trash: []string{s.Path}})
				continue
			}
			live = true
		case SrcLoaded:
			if strings.HasPrefix(s.Path, "hx-app-") && regs.units[s.Path] == "" {
				out = append(out, Finding{Kind: OrphanUnit, App: c.Key, Reason: "transient unit " + s.Active + " with no registered app; stop it yourself if it is not wanted", Paths: []string{s.Path}})
			}
			live = true
		case SrcProcess:
			live = true
		}
	}
	if live && c.Registered == "" {
		out = append(out, Finding{Kind: Unregistered, App: c.Key, Reason: "not registered with hx-webxd", Paths: sourcePaths(c.Sources)})
	}
	// Builds beside the current one in the apps dir: stale when a symlink says which is current, duplicates when nothing does
	var extra []Source
	for _, s := range images {
		if r, _ := filepath.EvalSymlinks(s.Path); s.Path != c.Current && r != c.Current {
			extra = append(extra, s)
		}
	}
	if len(extra) > 0 {
		kind, why := Stale, "older builds in the apps dir; the symlink runs "+filepath.Base(c.Current)
		if c.AppImage == c.Current {
			kind, why = Duplicate, "several builds and no symlink saying which is current; the newest is "+filepath.Base(c.Current)
		}
		out = append(out, fileFinding(kind, c.Key, why, extra))
	}
	if len(desks) > 1 {
		out = append(out, Finding{Kind: Duplicate, App: c.Key, Reason: "several menu entries for one app", Paths: sourcePaths(desks), Trash: sourcePaths(desks[1:])})
	}
	sort.Slice(olds, func(i, j int) bool {
		if c := CompareVersions(olds[i].Version, olds[j].Version); c != 0 {
			return c > 0
		}
		return olds[i].ModTime.After(olds[j].ModTime)
	})
	if len(olds) > m.cfg.KeepOld {
		out = append(out, fileFinding(Stale, c.Key, "replaced builds beyond the newest "+strconv.Itoa(m.cfg.KeepOld)+" in .old", olds[m.cfg.KeepOld:]))
	}
	if !live && len(olds) > 0 && len(olds) <= m.cfg.KeepOld {
		out = append(out, fileFinding(Stale, c.Key, "replaced builds of an app with no current build", olds))
	}
	return out
}

func fileFinding(kind FindingKind, key, why string, srcs []Source) Finding {
	f := Finding{Kind: kind, App: key, Reason: why, Paths: sourcePaths(srcs)}
	f.Trash = f.Paths
	for _, s := range srcs {
		f.Bytes += s.Size
	}
	return f
}

func sourcePaths(srcs []Source) []string {
	out := make([]string, 0, len(srcs))
	for _, s := range srcs {
		out = append(out, s.Path)
	}
	return out
}

// Lookup returns the candidate the scan knows by key
func (r Report) Lookup(key string) (Candidate, bool) {
	for _, c := range r.Candidates {
		if c.Key == key {
			return c, true
		}
	}
	return Candidate{}, false
}
