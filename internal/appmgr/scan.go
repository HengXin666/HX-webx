package appmgr

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// SourceKind is where a scan found a trace of an app
type SourceKind string

const (
	SrcAppImage SourceKind = "appimage"
	SrcOld      SourceKind = "old"
	SrcDesktop  SourceKind = "desktop"
	SrcUnitFile SourceKind = "unit-file"
	SrcLoaded   SourceKind = "loaded-unit"
	SrcProcess  SourceKind = "process"
)

// Source is one file, unit or process the scan found; the scan only reads
type Source struct {
	Kind SourceKind `json:"kind"`
	// Path is a file path, a unit name for a loaded unit, or /proc/<pid> for a process
	Path string `json:"path"`
	// Target is where a symlink points, or the program an Exec / ExecStart runs, resolved
	Target  string    `json:"target,omitempty"`
	Version string    `json:"version,omitempty"`
	Link    bool      `json:"link,omitempty"`
	Size    int64     `json:"size,omitempty"`
	ModTime time.Time `json:"modTime,omitempty"`
	// Missing: the symlink target or the program to run does not exist
	Missing bool   `json:"missing,omitempty"`
	Title   string `json:"title,omitempty"`
	Icon    string `json:"icon,omitempty"`
	Active  string `json:"active,omitempty"`
	argv    []string
	key     string
}

// unitSkip are units of hx-webx itself and test rigs, never offered as apps
func unitSkip(unit string) bool {
	return strings.HasPrefix(unit, "hx-webx") || strings.HasPrefix(unit, "hx-agent-test") || strings.Contains(unit, "@") ||
		strings.HasSuffix(unit, "-fallback.service")
}

func isAppImage(p string) bool { return strings.HasSuffix(strings.ToLower(p), ".appimage") }

func listDir(dir string) []os.DirEntry {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	return entries
}

// appImages lists *.AppImage in dir; symlinks carry their target's version
func (m *Manager) appImages(dir string, kind SourceKind) []Source {
	var out []Source
	for _, e := range listDir(dir) {
		if !isAppImage(e.Name()) {
			continue
		}
		p := filepath.Join(dir, e.Name())
		li, err := os.Lstat(p)
		if err != nil {
			continue
		}
		name, ver := SplitAppImage(p)
		s := Source{Kind: kind, Path: p, Version: ver, ModTime: li.ModTime(), key: baseKey(name)}
		if li.Mode()&os.ModeSymlink != 0 {
			s.Link = true
			if t, err := filepath.EvalSymlinks(p); err == nil {
				s.Target = t
				_, s.Version = SplitAppImage(t)
			} else {
				s.Missing = true
				s.Target, _ = os.Readlink(p)
			}
		} else if li.Mode().IsRegular() {
			s.Size = li.Size()
		} else {
			continue
		}
		out = append(out, s)
	}
	return out
}

// resolveProgram finds argv[0]: an absolute path as is, a bare name in the PATH dirs; missing when nothing runs
func (m *Manager) resolveProgram(prog string) (string, bool) {
	if prog == "" {
		return "", false
	}
	if strings.HasPrefix(prog, "/") {
		if strings.Contains(prog, "@") {
			return prog, false
		}
		if _, err := os.Stat(prog); err != nil {
			return prog, false
		}
		if r, err := filepath.EvalSymlinks(prog); err == nil {
			return r, true
		}
		return prog, true
	}
	if strings.Contains(prog, "/") {
		return prog, false
	}
	for _, d := range m.cfg.PathDirs {
		p := filepath.Join(d, prog)
		if fi, err := os.Stat(p); err == nil && !fi.IsDir() {
			if r, err := filepath.EvalSymlinks(p); err == nil {
				return r, true
			}
			return p, true
		}
	}
	return prog, false
}

// programKey is the app an Exec belongs to when it runs an AppImage, else fallback
func programKey(resolved, fallback string) string {
	if isAppImage(resolved) {
		name, _ := SplitAppImage(resolved)
		return baseKey(name)
	}
	return baseKey(fallback)
}

// desktops reads the user's menu entries that are ours: an AppImage, a program under the apps dir, or an hx name
func (m *Manager) desktops() []Source {
	dir := filepath.Join(m.cfg.DataHome, "applications")
	var out []Source
	for _, e := range listDir(dir) {
		if !strings.HasSuffix(e.Name(), ".desktop") {
			continue
		}
		p := filepath.Join(dir, e.Name())
		b, err := readSmall(p, 256<<10)
		if err != nil {
			continue
		}
		d := parseDesktop(string(b))
		if d["Type"] != "Application" || d["Hidden"] == "true" || d["Exec"] == "" {
			continue
		}
		argv := splitExec(d["Exec"])
		if len(argv) == 0 {
			continue
		}
		id := strings.TrimSuffix(e.Name(), ".desktop")
		resolved, ok := m.resolveProgram(argv[0])
		if ok && d["TryExec"] != "" {
			_, ok = m.resolveProgram(d["TryExec"])
		}
		ours := isAppImage(argv[0]) || isAppImage(resolved) || strings.HasPrefix(argv[0], m.cfg.AppsDir+"/") ||
			strings.HasPrefix(strings.ToLower(id), "hx") || strings.HasPrefix(strings.ToLower(d["Name"]), "hx")
		if !ours {
			continue
		}
		title := d["Name"]
		if zh := d["Name[zh_CN]"]; zh != "" {
			title = zh
		}
		out = append(out, Source{Kind: SrcDesktop, Path: p, Target: resolved, Missing: !ok, Title: title, Icon: d["Icon"],
			argv: argv, key: programKey(resolved, id)})
	}
	return out
}

// unitFiles reads hx-*.service files the owner or an app's installer put in the user unit dirs
func (m *Manager) unitFiles() []Source {
	var out []Source
	seen := map[string]bool{}
	for _, dir := range []string{filepath.Join(m.cfg.ConfigHome, "systemd", "user"), filepath.Join(m.cfg.DataHome, "systemd", "user")} {
		for _, e := range listDir(dir) {
			n := e.Name()
			if !strings.HasPrefix(n, "hx-") || !strings.HasSuffix(n, ".service") || unitSkip(n) || seen[n] {
				continue
			}
			p := filepath.Join(dir, n)
			b, err := readSmall(p, 64<<10)
			if err != nil {
				continue
			}
			seen[n] = true
			u := parseUnit(string(b))
			argv := splitExec(u["ExecStart"])
			resolved, ok := "", false
			if len(argv) > 0 {
				resolved, ok = m.resolveProgram(argv[0])
			}
			out = append(out, Source{Kind: SrcUnitFile, Path: p, Target: resolved, Missing: !ok, Title: u["Description"],
				argv: argv, key: programKey(resolved, n)})
		}
	}
	return out
}

// loadedUnits asks systemd for hx-* services, running or failed; a missing manager only skips this source
func (m *Manager) loadedUnits(ctx context.Context) ([]Source, string) {
	if m.cfg.Units == nil {
		return nil, ""
	}
	listed, err := m.cfg.Units.List(ctx, "hx-*.service")
	if err != nil {
		return nil, "loaded units not read: " + err.Error()
	}
	var out []Source
	for _, l := range listed {
		if unitSkip(l.Unit) || (l.Active != "active" && l.Active != "activating" && l.Active != "failed") {
			continue
		}
		out = append(out, Source{Kind: SrcLoaded, Path: l.Unit, Active: string(l.Active), key: baseKey(l.Unit)})
	}
	return out, ""
}

// processes finds running AppImages: the AppImage runtime stays alive with the file as its exe
func (m *Manager) processes() []Source {
	var out []Source
	for _, e := range listDir(m.cfg.ProcRoot) {
		if _, err := strconv.Atoi(e.Name()); err != nil {
			continue
		}
		dir := filepath.Join(m.cfg.ProcRoot, e.Name())
		exe, _ := os.Readlink(filepath.Join(dir, "exe"))
		exe = strings.TrimSuffix(exe, " (deleted)")
		if !isAppImage(exe) {
			if b, err := readSmall(filepath.Join(dir, "cmdline"), 8<<10); err == nil {
				exe, _, _ = strings.Cut(string(b), "\x00")
			}
		}
		if !isAppImage(exe) {
			continue
		}
		name, ver := SplitAppImage(exe)
		out = append(out, Source{Kind: SrcProcess, Path: dir, Target: exe, Version: ver, key: baseKey(name)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Path < out[j].Path })
	return out
}

// readSmall reads a file up to limit bytes, so a huge or special file cannot stall the scan
func readSmall(p string, limit int64) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, limit))
}
