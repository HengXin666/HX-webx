package daemon

import (
	"context"
	"log/slog"
	"os"
	"sync/atomic"
	"time"

	"github.com/HengXin666/HX-webx/internal/api"
	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/lifecycle"
	"github.com/HengXin666/HX-webx/internal/sd"
	"github.com/HengXin666/HX-webx/internal/store"
)

// lastTick is when a supervisor last finished a tick, in unix nanoseconds; zero while units are not managed
var lastTick atomic.Int64

// sdNotify sends one sd_notify state; outside a notify unit it does nothing
func sdNotify(log *slog.Logger, state string) {
	if _, err := sd.Notify(state); err != nil {
		log.Warn("sd_notify", "err", err)
	}
}

// watchdog pings systemd at half of WatchdogSec while the store answers and the supervisors keep ticking.
// A hung store or a stuck tick stops the pings, and systemd aborts and restarts the daemon
func watchdog(ctx context.Context, st *store.Store, log *slog.Logger) {
	interval, ok := sd.WatchdogInterval()
	if !ok {
		return
	}
	every(ctx, interval/2, func() {
		if st != nil {
			pctx, cancel := context.WithTimeout(ctx, interval/2)
			err := st.Ping(pctx)
			cancel()
			if err != nil {
				log.Warn("watchdog: store does not answer; not pinging", "err", err)
				return
			}
		}
		if t := lastTick.Load(); t != 0 && time.Since(time.Unix(0, t)) > interval {
			log.Warn("watchdog: supervisors stopped ticking; not pinging", "last", time.Unix(0, t))
			return
		}
		sdNotify(log, "WATCHDOG=1")
	})
}

// ingestSpool moves what the upgrader and safe mode spooled into the event log; stored without alerts, since those
// already notified the desktop when they happened
func ingestSpool(ctx context.Context, paths *lifecycle.Paths, st *store.Store, log *slog.Logger) {
	if paths == nil || st.ReadOnly != "" {
		return
	}
	n, err := lifecycle.Drain(*paths, func(e event.Event) error {
		e.Message = api.RedactMessage(e.Message)
		_, err := st.AppendEvent(ctx, e)
		return err
	})
	if err != nil {
		log.Warn("lifecycle spool", "err", err)
	}
	if n > 0 {
		log.Info("lifecycle events ingested", "count", n)
	}
}

// quitter is the API's quit: mark the daemon quit, stop the socket unit so nothing re-activates it, and end serve with exit 0
func quitter(paths *lifecycle.Paths, end context.CancelFunc, log *slog.Logger) func(by string) error {
	return func(by string) error {
		if paths != nil {
			if err := lifecycle.WriteStopMarker(*paths, by); err != nil {
				return err
			}
		}
		log.Warn("quit requested; systemd will not restart the daemon until hx-webxd start", "by", by)
		go func() {
			// Let the response reach the caller first
			time.Sleep(300 * time.Millisecond)
			if os.Getenv("INVOCATION_ID") != "" {
				if _, err := (lifecycle.UserSystemctl{}).Run(context.Background(), "stop", "--no-block", "--", lifecycle.UnitSocket); err != nil {
					log.Warn("stop socket unit", "err", err)
				}
			}
			end()
		}()
		return nil
	}
}

// enterSafeMode is said once per safe-mode episode: a desktop notification and a spooled event; a later ready daemon clears it
func enterSafeMode(ctx context.Context, cfg Config, reason string, log *slog.Logger) {
	log.Error("SAFE MODE: the daemon kept failing; serving read-only, starting nothing", "reason", reason)
	if cfg.Lifecycle == nil {
		return
	}
	p := *cfg.Lifecycle
	if _, err := os.Stat(p.SafeMarker()); err == nil {
		return
	}
	_ = os.MkdirAll(p.StateDir, 0o700)
	_ = os.WriteFile(p.SafeMarker(), []byte(time.Now().UTC().Format(time.RFC3339)+" "+reason+"\n"), 0o600)
	_ = lifecycle.Record(p, "error", "lifecycle.safe_mode", "hx-webxd entered safe mode: "+reason, nil)
	if cfg.Desktop != nil {
		body := "hx-webxd kept crashing and is now read-only; managed services keep running. Fix the cause, then run hx-webxd start"
		if err := cfg.Desktop.Send(ctx, "HX-webx safe mode", body, "critical"); err != nil {
			log.Warn("safe mode notification", "err", err)
		}
	}
}

// leftSafeMode clears the marker once a normal daemon is ready, so the next episode notifies again
func leftSafeMode(cfg Config) {
	if cfg.Lifecycle != nil {
		_ = os.Remove(cfg.Lifecycle.SafeMarker())
	}
}
