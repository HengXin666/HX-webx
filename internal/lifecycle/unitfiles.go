package lifecycle

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"text/template"

	"github.com/HengXin666/HX-webx/internal/units"
)

// DefaultListen is the daemon's loopback port; the Node panel keeps 36000 until the cutover
const DefaultListen = "127.0.0.1:36100"

// UnitParams fills the unit templates; paths are absolute, the state and runtime dirs use the user manager's %S and %t
type UnitParams struct {
	Root    string
	DataDir string
	Listen  string
}

// UnitFile is one file install.sh writes into the unit dir
type UnitFile struct {
	Name    string
	Content []byte
}

const header = "# Written by hx-webxd unit-files (install.sh); override values in {{.Self}}.d/*.conf, this file is rewritten\n"

// The stop marker lives in the state dir so both the socket and the service can test it with %S
const stopCondition = "ConditionPathExists=!%S/hx-webx/stopped"

var socketTmpl = header + `[Unit]
Description=HX-webx daemon listeners (held while the daemon restarts or upgrades)
Documentation=https://github.com/HengXin666/HX-webx
` + stopCondition + `

[Socket]
ListenStream={{.Listen}}
ListenStream=%t/hx-webxd.sock
SocketMode=0600
DirectoryMode=0700
RemoveOnStop=yes
FileDescriptorName=hx-webx
Service=hx-webxd.service

[Install]
WantedBy=sockets.target
`

var serveArgs = `serve --data-dir {{.DataDir}} --state-dir %S/hx-webx --listen {{.Listen}} --socket %t/hx-webxd.sock --web-root {{.Root}}/current/web`

var serviceTmpl = header + `[Unit]
Description=HX-webx daemon
Documentation=https://github.com/HengXin666/HX-webx
` + stopCondition + `
After=hx-webx.socket
# Crash backoff: 1s growing to 20s over 4 steps; the 6th start inside 3 minutes gives up and hands over
StartLimitIntervalSec=180
StartLimitBurst=6
OnFailure=hx-webxd-recover.service hx-webxd-safe.service

[Service]
Type=notify
NotifyAccess=main
Sockets=hx-webx.socket
ExecStart={{.Root}}/current/hx-webxd ` + serveArgs + `
Slice=hx-webx.slice
Restart=on-failure
# direct: an automatic restart skips the failed state, so OnFailure= fires only when restarts give up
RestartMode=direct
RestartSec=1s
RestartSteps=4
RestartMaxDelaySec=20s
TimeoutStartSec=90s
TimeoutStopSec=15s
WatchdogSec=20s
TimeoutAbortSec=10s
# The user manager clamps this to its own floor (100 on Arch); it still asks to be killed last
OOMScoreAdjust=-100
MemoryHigh=192M
MemoryMax=256M
UMask=0077

[Install]
WantedBy=default.target
`

var safeTmpl = header + `[Unit]
Description=HX-webx daemon in safe mode (read-only, starts nothing)
Documentation=https://github.com/HengXin666/HX-webx
` + stopCondition + `
# Takes over the listeners itself: starting the normal daemon or its socket ends safe mode, and the other way round
Conflicts=hx-webxd.service hx-webx.socket
After=hx-webxd.service hx-webx.socket
StartLimitIntervalSec=300
StartLimitBurst=3

[Service]
Type=notify
NotifyAccess=main
ExecStart={{.Root}}/current/hx-webxd ` + serveArgs + ` --safe-mode
Slice=hx-webx.slice
Restart=on-failure
RestartSec=5s
TimeoutStartSec=60s
TimeoutStopSec=15s
WatchdogSec=20s
TimeoutAbortSec=10s
MemoryMax=256M
UMask=0077
`

var recoverTmpl = header + `[Unit]
Description=HX-webx automatic rollback when the daemon fails soon after an upgrade
Documentation=https://github.com/HengXin666/HX-webx
# Runs the version the upgrade replaced; without one there is nothing to roll back to
ConditionPathExists={{.Root}}/previous/hx-webxd

[Service]
Type=oneshot
ExecStart={{.Root}}/previous/hx-webxd recover --root {{.Root}} --data-dir {{.DataDir}} --state-dir %S/hx-webx
Slice=hx-webx.slice
TimeoutStartSec=180s
`

// RenderUnits is every unit file of an installation, in the order install.sh reports them; the slices come from internal/units
func RenderUnits(p UnitParams) ([]UnitFile, error) {
	if p.Listen == "" {
		p.Listen = DefaultListen
	}
	if !filepath.IsAbs(p.Root) || !filepath.IsAbs(p.DataDir) {
		return nil, fmt.Errorf("unit paths must be absolute: root %q, data dir %q", p.Root, p.DataDir)
	}
	var out []UnitFile
	for _, t := range []struct{ name, tmpl string }{
		{UnitSocket, socketTmpl}, {UnitService, serviceTmpl}, {UnitSafe, safeTmpl}, {UnitRecover, recoverTmpl},
	} {
		tp, err := template.New(t.name).Parse(t.tmpl)
		if err != nil {
			return nil, err
		}
		var b bytes.Buffer
		if err := tp.Execute(&b, struct {
			UnitParams
			Self string
		}{p, t.name}); err != nil {
			return nil, err
		}
		out = append(out, UnitFile{t.name, b.Bytes()})
	}
	for _, s := range units.DefaultSlices {
		out = append(out, UnitFile{s.Name, s.File()})
	}
	return out, nil
}

// WriteUnits writes each file whose content differs, atomically, and returns the names it changed
func WriteUnits(dir string, files []UnitFile) ([]string, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	var changed []string
	for _, f := range files {
		path := filepath.Join(dir, f.Name)
		if have, err := os.ReadFile(path); err == nil && bytes.Equal(have, f.Content) {
			continue
		}
		tmp := path + ".tmp"
		if err := os.WriteFile(tmp, f.Content, 0o644); err != nil {
			return changed, err
		}
		if err := os.Rename(tmp, path); err != nil {
			os.Remove(tmp)
			return changed, err
		}
		changed = append(changed, f.Name)
	}
	return changed, nil
}
