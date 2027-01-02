package legacy

import (
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/HengXin666/HX-webx/internal/group"
	"github.com/HengXin666/HX-webx/internal/service"
)

// legacyCritical were hard-coded as never-give-up services before pinned existed
var legacyCritical = []service.Name{"hx-pxy", "hxcp", "hx-browser"}

// readLedger lists the one-shot Node migrations already applied to dir
func readLedger(dir string) map[string]bool {
	var ledger struct {
		Applied []string `json:"applied"`
	}
	b, err := os.ReadFile(filepath.Join(dir, "migrations.json"))
	if err == nil {
		_ = json.Unmarshal(b, &ledger)
	}
	out := map[string]bool{}
	for _, id := range ledger.Applied {
		out[id] = true
	}
	return out
}

// derivePinned repeats Node's pinned-v1 step for a dir it never ran on:
// pinned = autostart group members, autostart plan items, critical services and the legacy names unless critical is false
func derivePinned(dir string, services []service.Service, critical map[service.Name]*bool, groups []group.Group, autostart map[service.Name]bool) int {
	members := map[service.Name][]service.Name{}
	pin := map[service.Name]bool{}
	for _, g := range groups {
		members[g.Name] = g.Members
		if autostart[g.Name] {
			for _, m := range g.Members {
				pin[m] = true
			}
		}
	}
	var plan struct {
		Items []struct {
			Kind string `json:"kind"`
			Name string `json:"name"`
		} `json:"items"`
	}
	if b, err := os.ReadFile(filepath.Join(dir, "autostart-plan.json")); err == nil {
		_ = json.Unmarshal(b, &plan)
	}
	for _, item := range plan.Items {
		switch item.Kind {
		case "group":
			for _, m := range members[service.Name(item.Name)] {
				pin[m] = true
			}
		case "service":
			pin[service.Name(item.Name)] = true
		}
	}
	for name, c := range critical {
		if c != nil && *c {
			pin[name] = true
		}
	}
	for _, name := range legacyCritical {
		if c := critical[name]; c == nil || *c {
			pin[name] = true
		}
	}
	n := 0
	for i := range services {
		if pin[services[i].Name] {
			services[i].Pinned = true
		}
		if services[i].Pinned {
			n++
		}
	}
	return n
}
