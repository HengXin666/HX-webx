package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/appmgr"
	"github.com/HengXin666/HX-webx/internal/store"
	"github.com/HengXin666/HX-webx/internal/units"
)

const appUsage = `usage:
  hx-webxd app scan     [--json]                  read-only: candidates and the tidy report
  hx-webxd app add      --manifest hxapp.json
  hx-webxd app add      --from KEY [--id ID] [--repo OWNER/NAME [--asset GLOB] [--sums SHA256SUMS]]
  hx-webxd app list     [--json]
  hx-webxd app check    ID
  hx-webxd app update   ID [--force] [--restart]
  hx-webxd app rollback ID [--restart]
  hx-webxd app remove   ID                        unregister; files stay
  hx-webxd app trash    PATH...                   move files the scan reports into the home trash
common flags: --data-dir DIR, --no-units (do not ask systemd), --json
environment: APPS_DIR (default ~/Apps), HX_WEBX_GITHUB_TOKEN (optional), HX_WEBX_GITHUB_API
`

type appFlags struct {
	fs      *flag.FlagSet
	dataDir *string
	noUnits *bool
	asJSON  *bool
}

func newAppFlags(name string) appFlags {
	fs, dataDir := flags("app " + name)
	return appFlags{fs: fs, dataDir: dataDir, noUnits: fs.Bool("no-units", false, "do not ask systemd"), asJSON: fs.Bool("json", false, "print JSON")}
}

// parse accepts flags before and after the positional arguments
func (f appFlags) parse(args []string) ([]string, error) {
	var pos []string
	for {
		if err := f.fs.Parse(args); err != nil {
			return nil, exitCode(2)
		}
		if f.fs.NArg() == 0 {
			return pos, nil
		}
		pos = append(pos, f.fs.Arg(0))
		args = f.fs.Args()[1:]
	}
}

func appCmd(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		fmt.Fprint(stderr, appUsage)
		return exitCode(2)
	}
	sub, rest := args[0], args[1:]
	f := newAppFlags(sub)
	var opts struct {
		manifest, from, id, repo, asset, sums *string
		force, restart                        *bool
	}
	switch sub {
	case "add":
		opts.manifest = f.fs.String("manifest", "", "hxapp.json to register")
		opts.from = f.fs.String("from", "", "candidate key from app scan")
		opts.id = f.fs.String("id", "", "id to register under")
		opts.repo = f.fs.String("repo", "", "GitHub owner/name its releases come from")
		opts.asset = f.fs.String("asset", "", "glob over release asset names")
		opts.sums = f.fs.String("sums", "", "release asset holding sha256 sums")
	case "update", "rollback":
		opts.force = f.fs.Bool("force", false, "install even when not newer")
		opts.restart = f.fs.Bool("restart", false, "restart the app's unit when it was running")
	case "scan", "list", "check", "remove", "trash":
	default:
		fmt.Fprint(stderr, appUsage)
		return exitCode(2)
	}
	pos, err := f.parse(rest)
	if err != nil {
		return err
	}
	ctx := context.Background()
	write := sub != "scan" && sub != "list"
	mgr, done, err := openManager(ctx, *f.dataDir, write, *f.noUnits)
	if err != nil {
		return err
	}
	defer done()
	out := printer{w: stdout, json: *f.asJSON}
	one := func() (app.ID, error) {
		if len(pos) != 1 {
			return "", fmt.Errorf("app %s needs one app id", sub)
		}
		return app.ParseID(pos[0])
	}
	switch sub {
	case "scan":
		rep, err := mgr.Scan(ctx)
		if err != nil {
			return err
		}
		return out.report(rep)
	case "list":
		all, err := mgr.List(ctx)
		if err != nil {
			return err
		}
		return out.list(all)
	case "add":
		switch {
		case *opts.manifest != "" && *opts.from == "":
			v, err := mgr.RegisterFile(ctx, *opts.manifest)
			if err != nil {
				return err
			}
			return out.value(v, fmt.Sprintf("registered %s (%s) version %q unit %s", v.ID, v.Title, v.Version, v.Unit))
		case *opts.from != "" && *opts.manifest == "":
			id := app.ID("")
			if *opts.id != "" {
				if id, err = app.ParseID(*opts.id); err != nil {
					return err
				}
			}
			v, notes, err := mgr.RegisterCandidate(ctx, *opts.from, appmgr.AddOptions{ID: id, Repo: *opts.repo, Asset: *opts.asset, Sums: *opts.sums})
			if err != nil {
				return err
			}
			for _, n := range notes {
				fmt.Fprintln(stdout, "note:", n)
			}
			return out.value(v, fmt.Sprintf("registered %s (%s) version %q unit %s", v.ID, v.Title, v.Version, v.Unit))
		}
		return errors.New("app add needs exactly one of --manifest or --from")
	case "check":
		id, err := one()
		if err != nil {
			return err
		}
		r, err := mgr.Check(ctx, id)
		if err != nil {
			return err
		}
		return out.value(r, fmt.Sprintf("%s installed %q latest %q newer %t", r.ID, r.Installed, r.Latest, r.Newer))
	case "update", "rollback":
		id, err := one()
		if err != nil {
			return err
		}
		o := appmgr.UpdateOptions{Force: *opts.force, Restart: *opts.restart}
		var r appmgr.UpdateResult
		if sub == "update" {
			r, err = mgr.Update(ctx, id, o)
		} else {
			r, err = mgr.Rollback(ctx, id, o)
		}
		if err != nil {
			return err
		}
		return out.update(r)
	case "remove":
		id, err := one()
		if err != nil {
			return err
		}
		if err := mgr.Remove(ctx, id); err != nil {
			return err
		}
		return out.value(map[string]string{"removed": string(id)}, "unregistered "+string(id)+"; its files, menu entry and units are untouched")
	case "trash":
		moved, err := mgr.Trash(ctx, pos)
		for _, t := range moved {
			fmt.Fprintf(stdout, "trashed %s -> %s\n", t.From, t.To)
		}
		return err
	}
	return nil
}

// openManager takes the data dir's writer lock for commands that write; scan and list only read, so they work beside a running daemon
func openManager(ctx context.Context, dataDir string, write, noUnits bool) (*appmgr.Manager, func(), error) {
	if dataDir == "" {
		return nil, nil, errors.New("no data dir")
	}
	cfg, err := appmgr.ConfigFromEnv()
	if err != nil {
		return nil, nil, err
	}
	if !noUnits {
		cfg.Units = units.Systemd{}
	}
	var st appmgr.Store
	closers := []func(){}
	done := func() {
		for i := len(closers) - 1; i >= 0; i-- {
			closers[i]()
		}
	}
	if write {
		lock, err := store.Acquire(dataDir)
		if errors.Is(err, store.ErrLocked) {
			return nil, nil, fmt.Errorf("%w; the running daemon owns writes to %s: ask it instead (POST /api/apps/register, /api/apps/{id}/check|update|rollback, /api/apps/trash, DELETE /api/apps/{id})", err, dataDir)
		}
		if err != nil {
			return nil, nil, err
		}
		closers = append(closers, func() { _ = lock.Release() })
		s, err := store.Open(ctx, dataDir)
		if err != nil {
			done()
			return nil, nil, err
		}
		closers = append(closers, func() { _ = s.Close() })
		st = s
	} else if s, err := store.OpenReadOnly(ctx, store.DBPath(dataDir)); err == nil {
		closers = append(closers, func() { _ = s.Close() })
		st = s
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	mgr, err := appmgr.New(cfg, st)
	if err != nil {
		done()
		return nil, nil, err
	}
	return mgr, done, nil
}

type printer struct {
	w    io.Writer
	json bool
}

func (p printer) value(v any, text string) error {
	if p.json {
		enc := json.NewEncoder(p.w)
		enc.SetIndent("", "  ")
		return enc.Encode(v)
	}
	_, err := fmt.Fprintln(p.w, text)
	return err
}

func (p printer) report(r appmgr.Report) error {
	if p.json {
		return p.value(r, "")
	}
	tw := tabwriter.NewWriter(p.w, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "KEY\tREGISTERED\tVERSION\tRUNNING\tRUN WITH\tSOURCES")
	for _, c := range r.Candidates {
		run := c.AppImage
		if c.Unit != "" {
			run = c.Unit
		} else if run == "" && len(c.Command) > 0 {
			run = c.Command[0]
		}
		kinds := map[string]int{}
		var order []string
		for _, s := range c.Sources {
			if kinds[string(s.Kind)] == 0 {
				order = append(order, string(s.Kind))
			}
			kinds[string(s.Kind)]++
		}
		var srcs []string
		for _, k := range order {
			srcs = append(srcs, fmt.Sprintf("%s:%d", k, kinds[k]))
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%t\t%s\t%s\n", c.Key, dash(string(c.Registered)), dash(c.Version), c.Running, dash(run), strings.Join(srcs, " "))
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	for _, f := range r.Findings {
		fmt.Fprintf(p.w, "%s %s: %s\n", f.Kind, f.App, f.Reason)
		for _, path := range f.Paths {
			mark := " "
			for _, t := range f.Trash {
				if t == path {
					mark = "*"
				}
			}
			fmt.Fprintf(p.w, "  %s %s\n", mark, path)
		}
	}
	for _, w := range r.Warnings {
		fmt.Fprintln(p.w, "warning:", w)
	}
	fmt.Fprintln(p.w, "scan changed nothing; * marks files `hx-webxd app trash` accepts")
	return nil
}

func (p printer) list(all []appmgr.Managed) error {
	if p.json {
		return p.value(all, "")
	}
	tw := tabwriter.NewWriter(p.w, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "ID\tTITLE\tSOURCE\tVERSION\tLATEST\tUNIT")
	for _, v := range all {
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\t%s\n", v.ID, v.Title, dash(v.Source), dash(v.Version), dash(v.Latest), v.Unit)
	}
	return tw.Flush()
}

func (p printer) update(r appmgr.UpdateResult) error {
	text := fmt.Sprintf("%s %s: %s -> %s changed=%t verified=%s restarted=%t", r.ID, r.Method, dash(r.From), dash(r.To), r.Changed, dash(r.Verified), r.Restarted)
	if r.Previous != "" {
		text += "\n  previous build kept at " + r.Previous
	}
	for _, n := range r.Notes {
		text += "\n  note: " + n
	}
	return p.value(r, text)
}

func dash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}
