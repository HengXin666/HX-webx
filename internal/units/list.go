package units

import (
	"context"
	"strings"
)

// Listed is one loaded unit as `systemctl list-units` prints it
type Listed struct {
	Unit   string
	Active ActiveState
	Sub    string
}

// Lister finds loaded units by glob, such as the running hx-app-* ones no declaration claims
type Lister interface {
	List(ctx context.Context, patterns ...string) ([]Listed, error)
}

// List runs one `systemctl --user list-units --all` for the patterns
func (Systemd) List(ctx context.Context, patterns ...string) ([]Listed, error) {
	argv := append([]string{"systemctl", "--user", "list-units", "--all", "--plain", "--no-legend", "--no-pager", "--type=service", "--"}, patterns...)
	out, err := run(ctx, quickTimeout, argv...)
	if err != nil {
		return nil, err
	}
	return parseList(out), nil
}

// parseList reads "UNIT LOAD ACTIVE SUB DESCRIPTION" lines
func parseList(out string) []Listed {
	var res []Listed
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) < 4 {
			continue
		}
		res = append(res, Listed{Unit: f[0], Active: ActiveState(f[2]), Sub: f[3]})
	}
	return res
}
