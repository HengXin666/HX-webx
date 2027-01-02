package units

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
)

// Slice is a slice unit file the daemon installs; the owner overrides its values with drop-ins in <name>.d/*.conf
type Slice struct {
	Name        string
	Description string
	// Limits are [Slice] assignments in file order
	Limits [][2]string
}

// DefaultSlices caps each kind on its own, so a runaway service cannot starve the desktop apps or the other way round.
// Percentages are of physical memory; hx-webx.slice itself has no hard cap because the daemon's own limits live on its unit
var DefaultSlices = []Slice{
	{Name: SliceDaemon, Description: "HX-webx daemon and everything it manages", Limits: [][2]string{{"CPUWeight", "100"}}},
	{Name: SliceServices, Description: "HX-webx web services", Limits: [][2]string{
		{"CPUWeight", "80"}, {"MemoryHigh", "50%"}, {"MemoryMax", "60%"}, {"TasksMax", "4096"},
	}},
	{Name: SliceApps, Description: "HX-webx desktop apps", Limits: [][2]string{
		{"CPUWeight", "100"}, {"MemoryHigh", "60%"}, {"MemoryMax", "70%"}, {"TasksMax", "8192"},
	}},
}

// File renders the unit file
func (s Slice) File() []byte {
	var b bytes.Buffer
	fmt.Fprintf(&b, "# Written by hx-webxd; override values in %s.d/*.conf, this file is rewritten\n", s.Name)
	fmt.Fprintf(&b, "[Unit]\nDescription=%s\n\n[Slice]\n", s.Description)
	for _, kv := range s.Limits {
		fmt.Fprintf(&b, "%s=%s\n", kv[0], kv[1])
	}
	return b.Bytes()
}

// UserUnitDir is $XDG_CONFIG_HOME/systemd/user
func UserUnitDir() (string, error) {
	base := os.Getenv("XDG_CONFIG_HOME")
	if base == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		base = filepath.Join(home, ".config")
	}
	return filepath.Join(base, "systemd", "user"), nil
}

// WriteSlices writes each slice file whose content differs and returns the names it wrote.
// A slice no unit has used yet is read on first use; one already loaded keeps its old values until the next login,
// because applying them now would take a daemon-reload
func WriteSlices(dir string, slices []Slice) ([]string, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	var wrote []string
	for _, s := range slices {
		path := filepath.Join(dir, s.Name)
		want := s.File()
		if have, err := os.ReadFile(path); err == nil && bytes.Equal(have, want) {
			continue
		}
		tmp := path + ".tmp"
		if err := os.WriteFile(tmp, want, 0o644); err != nil {
			return wrote, err
		}
		if err := os.Rename(tmp, path); err != nil {
			_ = os.Remove(tmp)
			return wrote, err
		}
		wrote = append(wrote, s.Name)
	}
	return wrote, nil
}
