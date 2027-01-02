// Package group is a named, ordered set of services started and stopped together
package group

import (
	"encoding/json"
	"errors"
	"math"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
	"github.com/HengXin666/HX-webx/internal/service"
)

// Group has no run state of its own; members may name services that are gone, the view marks them missing
type Group struct {
	Name        service.Name
	Title       string
	Description string
	Order       int
	// Members is the start order, lowercase and without duplicates
	Members   []service.Name
	Source    service.Source
	CreatedAt time.Time
	UpdatedAt time.Time
	Extra     json.RawMessage
}

// Legacy is the pre-pinned autostart flag, read only to derive pinned services
type Legacy struct {
	Autostart bool
}

var knownKeys = []string{"name", "title", "description", "order", "members", "source", "createdAt", "updatedAt", "autostart"}

// Parse reads one data/groups.json entry the way normalizeGroup did
func Parse(o rawjson.Object) (Group, Legacy, error) {
	var g Group
	fail := func(err error) (Group, Legacy, error) { return Group{}, Legacy{}, err }
	name, err := o.String("name")
	if err != nil {
		return fail(err)
	}
	if g.Name, err = service.ParseName(name); err != nil {
		return fail(err)
	}
	if g.Title, err = o.String("title"); err != nil {
		return fail(err)
	}
	if g.Description, err = o.String("description"); err != nil {
		return fail(err)
	}
	g.Title, g.Description = strings.TrimSpace(g.Title), strings.TrimSpace(g.Description)
	order, _, err := o.Int("order")
	if err != nil {
		return fail(err)
	}
	if order < math.MinInt32 || order > math.MaxInt32 {
		return fail(errors.New("order is out of range"))
	}
	g.Order = int(order)
	members, err := o.Array("members")
	if err != nil {
		return fail(err)
	}
	seen := map[service.Name]bool{}
	for _, raw := range members {
		var m string
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		n, err := service.ParseName(strings.ToLower(strings.TrimSpace(m)))
		if err != nil || seen[n] {
			continue
		}
		seen[n] = true
		g.Members = append(g.Members, n)
	}
	src, err := o.String("source")
	if err != nil {
		return fail(err)
	}
	if g.Source, err = service.ParseSource(src); err != nil {
		return fail(err)
	}
	created, _, err := o.Int("createdAt")
	if err != nil {
		return fail(err)
	}
	updated, _, err := o.Int("updatedAt")
	if err != nil {
		return fail(err)
	}
	g.CreatedAt, g.UpdatedAt = time.UnixMilli(created), time.UnixMilli(updated)
	autostart, err := o.Bool("autostart")
	if err != nil {
		return fail(err)
	}
	g.Extra = o.Extra(knownKeys...)
	return g, Legacy{Autostart: autostart}, nil
}
