package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/HengXin666/HX-webx/internal/lifecycle"
)

// lifecycleCmd runs the daemon's own install, upgrade and quit commands; see internal/lifecycle
func lifecycleCmd(name string, args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(stderr)
	def := lifecycle.DefaultPaths()
	root := fs.String("root", def.Root, "install root holding versions/, current and previous")
	dataDir := fs.String("data-dir", def.DataDir, "daemon data dir")
	stateDir := fs.String("state-dir", def.StateDir, "quit marker, upgrade record and lifecycle spool")
	var from, sha, listen, out *string
	var readyTimeout, probation *time.Duration
	var restoreDB *bool
	switch name {
	case "upgrade":
		from = fs.String("from", "", "new binary: a file or an http(s) URL")
		sha = fs.String("sha256", "", "expected SHA-256; default reads <from>.sha256")
		readyTimeout = fs.Duration("ready-timeout", 60*time.Second, "how long the new version has to report READY")
		probation = fs.Duration("probation", 30*time.Second, "how long a ready new version is watched before the upgrade commits")
	case "rollback":
		restoreDB = fs.Bool("restore-db", false, "also put back the database snapshot taken before the last upgrade")
	case "unit-files":
		listen = fs.String("listen", lifecycle.DefaultListen, "loopback address the socket unit listens on")
		out = fs.String("out", "", "unit dir to write into; empty prints the files")
	}
	if err := fs.Parse(args); err != nil {
		return exitCode(2)
	}
	p := lifecycle.Paths{Root: *root, DataDir: *dataDir, StateDir: *stateDir, UnitDir: def.UnitDir}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	up := &lifecycle.Upgrader{Paths: p, Out: stdout}
	switch name {
	case "upgrade":
		if *from == "" {
			return errors.New("upgrade needs --from")
		}
		up.ReadyTimeout, up.Probation = *readyTimeout, *probation
		return up.Upgrade(ctx, *from, *sha)
	case "rollback":
		return up.Rollback(ctx, *restoreDB)
	case "recover":
		rolled, err := up.Recover(ctx, lifecycle.RecoverWindow)
		if err == nil && !rolled {
			fmt.Fprintln(stdout, "no upgrade to blame; safe mode takes over")
		}
		return err
	case "quit":
		return quit(ctx, p, stdout)
	case "start":
		return start(ctx, p, stdout)
	case "unit-files":
		return unitFiles(p, *listen, *out, stdout)
	}
	return exitCode(2)
}

// quit writes the stop marker first, so neither the socket nor a restart brings the daemon back, then stops its units.
// Managed services and apps have their own units and keep running
func quit(ctx context.Context, p lifecycle.Paths, stdout io.Writer) error {
	if err := lifecycle.WriteStopMarker(p, "cli"); err != nil {
		return err
	}
	if _, err := (lifecycle.UserSystemctl{}).Run(ctx, "stop", "--", lifecycle.UnitSocket, lifecycle.UnitService, lifecycle.UnitSafe); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "hx-webxd quit; it stays down until hx-webxd start")
	return nil
}

// start clears the quit marker and any safe-mode or start-limit state, then starts the socket and the daemon
func start(ctx context.Context, p lifecycle.Paths, stdout io.Writer) error {
	if err := lifecycle.ClearStopMarker(p); err != nil {
		return err
	}
	_ = os.Remove(p.SafeMarker())
	ctl := lifecycle.UserSystemctl{}
	_, _ = ctl.Run(ctx, "reset-failed", "--", lifecycle.UnitService, lifecycle.UnitSocket, lifecycle.UnitSafe)
	if _, err := ctl.Run(ctx, "start", "--", lifecycle.UnitSocket, lifecycle.UnitService); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "hx-webxd started")
	return nil
}

func unitFiles(p lifecycle.Paths, listen, out string, stdout io.Writer) error {
	root, err := filepath.Abs(p.Root)
	if err != nil {
		return err
	}
	data, err := filepath.Abs(p.DataDir)
	if err != nil {
		return err
	}
	files, err := lifecycle.RenderUnits(lifecycle.UnitParams{Root: root, DataDir: data, Listen: listen})
	if err != nil {
		return err
	}
	if out == "" {
		for _, f := range files {
			fmt.Fprintf(stdout, "### %s\n%s\n", f.Name, f.Content)
		}
		return nil
	}
	changed, err := lifecycle.WriteUnits(out, files)
	for _, n := range changed {
		fmt.Fprintln(stdout, "wrote", filepath.Join(out, n))
	}
	return err
}
