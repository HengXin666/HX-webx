package supervise

import (
	"context"
	"flag"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
	"github.com/HengXin666/HX-webx/internal/service"
)

var update = flag.Bool("update", false, "rewrite golden files")

func golden(t *testing.T, name string, args []string) {
	t.Helper()
	got := strings.Join(args, "\n") + "\n"
	path := filepath.Join("testdata", name)
	if *update {
		if err := os.WriteFile(path, []byte(got), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(want) != got {
		t.Fatalf("%s differs; got:\n%s", name, got)
	}
}

func TestServiceUnitCarriesTheDeployFields(t *testing.T) {
	stop, ready := 3*time.Second, 15*time.Second
	svc := service.Service{
		Name: "api", Host: "127.0.0.1", Port: 3000, Workdir: "/srv/it's api", StartCommand: "npm run start; echo done",
		Pinned: true, Deploy: service.Deploy{Env: map[string]string{"LOG_LEVEL": "info"}, PreStart: "make build", StopTimeout: &stop, ReadyTimeout: &ready},
	}
	e, ok := ServiceEntry(svc)
	if !ok || e.ReadyTimeout != ready || e.Legacy[0] != "hx-app-svc-api.service" {
		t.Fatalf("entry = %+v", e)
	}
	golden(t, "service-pinned.golden", e.Transient.Args(257))

	svc.Pinned, svc.Deploy = false, service.Deploy{}
	e, _ = ServiceEntry(svc)
	golden(t, "service-default.golden", e.Transient.Args(257))

	if _, ok := ServiceEntry(service.Service{Name: "ext", Port: 1}); ok {
		t.Fatal("a service with no start command must not be run")
	}
}

func TestAppEntries(t *testing.T) {
	a := app.App{ID: "mitemite", Title: "HX-MiteMite", Kind: app.KindDesktop, Pinned: true,
		Runner: app.Transient{Exec: []string{"/opt/HX-MiteMite.AppImage"}, Env: map[string]string{"QT_QPA_PLATFORM": "wayland"}, Restart: app.RestartNo, RestartSec: 2}}
	golden(t, "app-transient.golden", AppEntry(a).Transient.Args(257))

	u := AppEntry(app.App{ID: "syncthing", Runner: app.Unit{Unit: "syncthing.service"}})
	if u.Unit != "syncthing.service" || u.Transient != nil {
		t.Fatalf("unit runner = %+v", u)
	}
}

func TestPortOpenTriesBothLoopbacks(t *testing.T) {
	ln, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		t.Skip("no IPv6 loopback")
	}
	defer ln.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	if !PortOpen(context.Background(), "localhost", port) || !PortOpen(context.Background(), "127.0.0.1", port) {
		t.Fatal("a server on ::1 only was not found")
	}
	ln.Close()
	if PortOpen(context.Background(), "127.0.0.1", port) {
		t.Fatal("closed port answered")
	}
}
