package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
)

// tickEvery is how often each supervisor reads its units; one systemctl show per kind per tick
const tickEvery = 2 * time.Second

// manager holds the two supervisors; they share the driver and the store and nothing else
type manager struct {
	services *supervise.Supervisor
	apps     *supervise.Supervisor
	groups   map[service.Name][]string
}

// records adapts the SQLite store to what a supervisor keeps
type records struct{ st *store.Store }

func (r records) UnitRecords(ctx context.Context, kind string) ([]supervise.Record, error) {
	rows, err := r.st.UnitStates(ctx, kind)
	if err != nil {
		return nil, err
	}
	out := make([]supervise.Record, 0, len(rows))
	for _, u := range rows {
		rec := supervise.Record{Kind: supervise.Kind(u.Kind), Key: u.Key, Intent: supervise.Intent(u.Intent), Unit: u.Unit}
		if err := json.Unmarshal(u.Breaker, &rec.Breaker); err != nil {
			return nil, fmt.Errorf("%s %s breaker: %w", u.Kind, u.Key, err)
		}
		out = append(out, rec)
	}
	return out, nil
}

func (r records) PutUnitRecord(ctx context.Context, rec supervise.Record) error {
	b, err := json.Marshal(rec.Breaker)
	if err != nil {
		return err
	}
	return r.st.PutUnitState(ctx, store.UnitState{Kind: string(rec.Kind), Key: rec.Key, Intent: string(rec.Intent), Unit: rec.Unit, Breaker: b})
}

func (r records) AppendEvent(ctx context.Context, e event.Event) error {
	return r.st.AppendEvent(ctx, e)
}

// startManager loads the declarations, installs the slices and adopts whatever already runs; it never starts anything itself
func startManager(ctx context.Context, st *store.Store, drv units.Driver, unitDir string, log *slog.Logger) (*manager, error) {
	if _, err := drv.Version(ctx); err != nil {
		return nil, err
	}
	if unitDir != "" {
		wrote, err := units.WriteSlices(unitDir, units.DefaultSlices)
		if err != nil {
			return nil, fmt.Errorf("write slices: %w", err)
		}
		if len(wrote) > 0 {
			log.Info("slice files written", "dir", unitDir, "slices", wrote)
		}
	}
	m := &manager{
		services: supervise.New(supervise.KindService, drv, records{st}, supervise.Options{Log: log}),
		apps:     supervise.New(supervise.KindApp, drv, records{st}, supervise.Options{Log: log}),
		groups:   map[service.Name][]string{},
	}
	svcs, err := st.Services(ctx)
	if err != nil {
		return nil, err
	}
	var se []supervise.Entry
	for _, s := range svcs {
		if e, ok := supervise.ServiceEntry(s); ok {
			se = append(se, e)
		}
	}
	apps, err := st.Apps(ctx)
	if err != nil {
		return nil, err
	}
	ae := make([]supervise.Entry, 0, len(apps))
	for _, a := range apps {
		ae = append(ae, supervise.AppEntry(a))
	}
	groups, err := st.Groups(ctx)
	if err != nil {
		return nil, err
	}
	for _, g := range groups {
		for _, member := range g.Members {
			m.groups[g.Name] = append(m.groups[g.Name], string(member))
		}
	}
	for _, p := range []struct {
		sup     *supervise.Supervisor
		entries []supervise.Entry
	}{{m.services, se}, {m.apps, ae}} {
		if err := p.sup.Load(ctx, p.entries); err != nil {
			return nil, err
		}
		if err := p.sup.Adopt(ctx); err != nil {
			return nil, fmt.Errorf("adopt: %w", err)
		}
	}
	for _, sup := range []*supervise.Supervisor{m.services, m.apps} {
		go loop(ctx, sup, log)
	}
	return m, nil
}

func loop(ctx context.Context, sup *supervise.Supervisor, log *slog.Logger) {
	t := time.NewTicker(tickEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := sup.Tick(ctx); err != nil && ctx.Err() == nil {
				log.Warn("tick", "err", err)
			}
		}
	}
}
