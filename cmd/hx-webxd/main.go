// hx-webxd manages Web services and HX-* desktop apps, each owned by its own systemd --user unit
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	// Quiet hours name IANA zones; embedded so validation does not depend on the host's zoneinfo
	_ "time/tzdata"

	"github.com/HengXin666/HX-webx/internal/appmgr"
	"github.com/HengXin666/HX-webx/internal/daemon"
	"github.com/HengXin666/HX-webx/internal/legacy"
	"github.com/HengXin666/HX-webx/internal/lifecycle"
	"github.com/HengXin666/HX-webx/internal/sd"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/units"
)

const usage = `usage:
  hx-webxd serve  [--data-dir DIR] [--listen 127.0.0.1:PORT] [--socket PATH] [--no-units] [--web-root DIR]
  hx-webxd import --from OLD_DATA_DIR [--data-dir DIR] [--dry-run]
  hx-webxd check  [--data-dir DIR]
  hx-webxd app    scan|add|list|check|update|rollback|remove|trash ...   (hx-webxd app for details)
  hx-webxd version
  hx-webxd upgrade --from FILE|URL [--sha256 HEX] [--ready-timeout 60s] [--probation 30s]
  hx-webxd rollback [--restore-db]
  hx-webxd quit | start
  hx-webxd unit-files --root DIR [--data-dir DIR] [--listen 127.0.0.1:PORT] [--out DIR]
`

// version is set at build time: -ldflags "-X main.version=<tag>"
var version = "dev"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, usage)
		return 2
	}
	var err error
	switch args[0] {
	case "serve":
		err = serve(args[1:], stderr)
	case "import":
		err = importCmd(args[1:], stdout)
	case "check":
		err = check(args[1:], stdout)
	case "app":
		err = appCmd(args[1:], stdout, stderr)
	case "version":
		fmt.Fprintln(stdout, version)
	case "upgrade", "rollback", "recover", "quit", "start", "unit-files":
		err = lifecycleCmd(args[0], args[1:], stdout, stderr)
	default:
		fmt.Fprint(stderr, usage)
		return 2
	}
	var exit exitCode
	switch {
	case errors.As(err, &exit):
		return int(exit)
	case err != nil:
		fmt.Fprintln(stderr, "hx-webxd:", err)
		return 1
	}
	return 0
}

// exitCode ends a command that already printed why
type exitCode int

func (e exitCode) Error() string { return fmt.Sprintf("exit %d", int(e)) }

// defaultDataDir follows XDG: $XDG_DATA_HOME/hx-webx, else ~/.local/share/hx-webx
func defaultDataDir() string {
	if d := os.Getenv("XDG_DATA_HOME"); d != "" {
		return filepath.Join(d, "hx-webx")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".local", "share", "hx-webx")
}

func flags(name string) (*flag.FlagSet, *string) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	dataDir := fs.String("data-dir", defaultDataDir(), "daemon data dir")
	return fs, dataDir
}

// xdgDir is $<env>/hx-webx, else ~/<fallback>/hx-webx; empty when neither is known
func xdgDir(env, fallback string) string {
	if d := os.Getenv(env); d != "" {
		return filepath.Join(d, "hx-webx")
	}
	if fallback == "" {
		return ""
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, fallback, "hx-webx")
}

func serve(args []string, stderr io.Writer) error {
	fs, dataDir := flags("serve")
	listen := fs.String("listen", "", "loopback address to listen on, such as 127.0.0.1:36100")
	runtimeDir := xdgDir("XDG_RUNTIME_DIR", "")
	defSocket := ""
	if runtimeDir != "" {
		defSocket = filepath.Join(runtimeDir, "hx-webxd.sock")
	}
	socket := fs.String("socket", defSocket, "Unix socket path; empty for none")
	noUnits := fs.Bool("no-units", false, "serve the store only; adopt, start and watch no systemd units")
	webRoot := fs.String("web-root", "", "built console to serve (web/dist); empty serves none")
	stateDir := fs.String("state-dir", xdgDir("XDG_STATE_HOME", filepath.Join(".local", "state")), "quit marker and lifecycle spool")
	safeMode := fs.Bool("safe-mode", false, "read-only API and panel; manage, start and redeploy nothing")
	if err := fs.Parse(args); err != nil {
		return exitCode(2)
	}
	if (*listen == "" && *socket == "" && os.Getenv("LISTEN_FDS") == "") || *dataDir == "" {
		return errors.New("serve needs --listen or --socket, and a data dir")
	}
	inherited, err := sd.Listeners()
	if err != nil {
		return err
	}
	cfg := daemon.Config{
		DataDir: *dataDir, Listen: *listen, Socket: *socket,
		AuthOff:     os.Getenv("HX_WEBX_AUTH") == "off",
		KillEnabled: os.Getenv("KILL_ENABLED") != "false",
		WebRoot:     *webRoot,
		Version:     version, SafeMode: *safeMode,
	}
	if mc, err := appmgr.ConfigFromEnv(); err == nil {
		cfg.AppMgr = &mc
	}
	for _, l := range inherited {
		cfg.Inherited = append(cfg.Inherited, l.Listener)
	}
	if *stateDir != "" {
		cfg.Lifecycle = &lifecycle.Paths{DataDir: *dataDir, StateDir: *stateDir}
	}
	if conf := xdgDir("XDG_CONFIG_HOME", ".config"); conf != "" {
		cfg.Tokens.AgentToken = filepath.Join(conf, "agent-token")
		cfg.Tokens.InitialPassword = filepath.Join(conf, "INITIAL-PASSWORD.txt")
	}
	if runtimeDir != "" {
		cfg.Tokens.DesktopToken = filepath.Join(runtimeDir, "token")
	}
	if !*noUnits {
		dir, err := units.UserUnitDir()
		if err != nil {
			return err
		}
		cfg.Units, cfg.UnitDir = units.Systemd{}, dir
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	log := slog.New(slog.NewTextHandler(stderr, nil))
	return daemon.Serve(ctx, cfg, log)
}

func importCmd(args []string, stdout io.Writer) error {
	fs, dataDir := flags("import")
	from := fs.String("from", "", "the Node panel's data dir; its files are only read")
	dryRun := fs.Bool("dry-run", false, "report what would be imported and write nothing")
	if err := fs.Parse(args); err != nil {
		return exitCode(2)
	}
	if *from == "" || *dataDir == "" {
		return errors.New("import needs --from and a data dir")
	}
	report, err := legacy.Read(*from)
	if err != nil {
		return err
	}
	report.Print(stdout)
	if *dryRun {
		fmt.Fprintln(stdout, "dry run: nothing written")
	} else if err := commit(*dataDir, report, stdout); err != nil {
		return err
	}
	if report.Failed() {
		fmt.Fprintln(stdout, "some entries were rejected; the old files are untouched, fix them and import again")
		return exitCode(1)
	}
	return nil
}

func commit(dataDir string, report legacy.Report, stdout io.Writer) error {
	lock, err := store.Acquire(dataDir)
	if err != nil {
		return err
	}
	defer lock.Release()
	ctx := context.Background()
	st, err := store.Open(ctx, dataDir)
	if err != nil {
		return err
	}
	defer st.Close()
	if err := st.Apply(ctx, report.Batch); err != nil {
		return err
	}
	c, err := st.Counts(ctx)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "%s now holds: services %d, groups %d, apps %d, credentials %d, events %d, notify %t, auth %t\n",
		st.Path(), c.Services, c.Groups, c.Apps, c.Credentials, c.Events, c.Notify, c.Auth)
	return nil
}

func check(args []string, stdout io.Writer) error {
	fs, dataDir := flags("check")
	if err := fs.Parse(args); err != nil {
		return exitCode(2)
	}
	if *dataDir == "" {
		return errors.New("check needs a data dir")
	}
	p, err := store.Check(context.Background(), *dataDir)
	if err != nil {
		return err
	}
	switch {
	case !p.Exists:
		fmt.Fprintf(stdout, "no database in %s; serve creates schema v%d\n", *dataDir, p.Latest)
	case p.Pending > 0:
		fmt.Fprintf(stdout, "schema v%d, this binary v%d: %d migration(s) pending, rehearsed on a copy\n", p.Version, p.Latest, p.Pending)
	default:
		fmt.Fprintf(stdout, "schema v%d, this binary v%d\n", p.Version, p.Latest)
	}
	for _, problem := range p.Problems {
		fmt.Fprintln(stdout, "problem:", problem)
	}
	if len(p.Problems) > 0 {
		return exitCode(1)
	}
	return nil
}
