package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/HengXin666/HX-webx/internal/api"
	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/supervise"
	"github.com/HengXin666/HX-webx/internal/units"
)

// tickEvery is how often each supervisor reads its units; one systemctl show per kind per tick
const tickEvery = 2 * time.Second

// records adapts the SQLite store to what a supervisor keeps; events go through the bus so the stream and alerts see them
type records struct {
	st  *store.Store
	bus *api.Bus
}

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
	return r.bus.AppendEvent(ctx, e)
}

// supervisors checks the manager, installs the slices and makes the two supervisors; nothing is started
func supervisors(ctx context.Context, rec records, drv units.Driver, unitDir string, log *slog.Logger) (*supervise.Supervisor, *supervise.Supervisor, error) {
	if _, err := drv.Version(ctx); err != nil {
		return nil, nil, err
	}
	if unitDir != "" {
		wrote, err := units.WriteSlices(unitDir, units.DefaultSlices)
		if err != nil {
			return nil, nil, fmt.Errorf("write slices: %w", err)
		}
		if len(wrote) > 0 {
			log.Info("slice files written", "dir", unitDir, "slices", wrote)
		}
	}
	return supervise.New(supervise.KindService, drv, rec, supervise.Options{Log: log}),
		supervise.New(supervise.KindApp, drv, rec, supervise.Options{Log: log}), nil
}

func every(ctx context.Context, d time.Duration, fn func()) {
	t := time.NewTicker(d)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			fn()
		}
	}
}

func tickLoop(ctx context.Context, sup *supervise.Supervisor, log *slog.Logger) {
	every(ctx, tickEvery, func() {
		if err := sup.Tick(ctx); err != nil && ctx.Err() == nil {
			log.Warn("tick", "err", err)
		}
		// A tick that returns, even with an error, is not a hang
		lastTick.Store(time.Now().UnixNano())
	})
}
