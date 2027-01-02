package daemon

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/api"
	"github.com/HengXin666/HX-webx/internal/lifecycle"
	"github.com/HengXin666/HX-webx/internal/store"
)

type countingDesktop struct{ sent chan string }

func (d countingDesktop) Send(_ context.Context, title, _, _ string) error {
	d.sent <- title
	return nil
}
func (countingDesktop) Available() (bool, string) { return true, "" }

func testConfig(t *testing.T) Config {
	dir := t.TempDir()
	return Config{
		DataDir: filepath.Join(dir, "data"), Version: "v9",
		Tokens:    api.Files{AgentToken: filepath.Join(dir, "cfg", "agent-token"), DesktopToken: filepath.Join(dir, "run", "token"), InitialPassword: filepath.Join(dir, "cfg", "pw")},
		Desktop:   quietDesktop{},
		Lifecycle: &lifecycle.Paths{DataDir: filepath.Join(dir, "data"), StateDir: filepath.Join(dir, "state")},
	}
}

func waitReady(t *testing.T, addr string) map[string]any {
	t.Helper()
	for i := 0; i < 250; i++ {
		if code, body, err := get(addr, "/health/ready"); err == nil && code == http.StatusOK {
			return body
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("never ready")
	return nil
}

// The socket unit's listener is served only once ready, so a client connected during startup gets the API, not a 503
func TestInheritedListenerIsServedOnceReadyAndKeptOpenForTheSocketUnit(t *testing.T) {
	cfg := testConfig(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	sock := filepath.Join(t.TempDir(), "s.sock")
	uln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	// As with a descriptor from systemd, closing it must leave the path to its owner
	uln.(*net.UnixListener).SetUnlinkOnClose(false)
	cfg.Inherited, cfg.Listen, cfg.Socket = []net.Listener{ln, uln}, "127.0.0.1:1", sock
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil))) }()
	// Sent before the daemon is ready; it waits in the backlog and is answered by the ready API
	code, body, err := get(addr, "/health/ready")
	if err != nil || code != http.StatusOK || body["ready"] != true {
		t.Fatalf("first request = %d %v %v", code, body, err)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(sock); err != nil {
		t.Fatalf("inherited socket path removed: %v", err)
	}
}

func TestQuitWritesTheMarkerAndEndsServeCleanly(t *testing.T) {
	cfg := testConfig(t)
	cfg.Listen = freeAddr(t)
	cfg.AuthOff = true
	done := make(chan error, 1)
	go func() { done <- Serve(context.Background(), cfg, slog.New(slog.NewTextHandler(io.Discard, nil))) }()
	waitReady(t, cfg.Listen)
	res, err := http.Post("http://"+cfg.Listen+"/api/daemon/quit", "application/json", nil)
	if err != nil || res.StatusCode != http.StatusOK {
		t.Fatalf("quit = %v %v", res, err)
	}
	res.Body.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("serve did not end after quit")
	}
	if !lifecycle.Stopped(*cfg.Lifecycle) {
		t.Fatal("no stop marker")
	}
}

func TestSafeModeIsReadOnlyNotifiesOnceAndSpools(t *testing.T) {
	cfg := testConfig(t)
	cfg.Listen = freeAddr(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	// A normal run first creates the database and login, then ingests nothing
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, cfg, log) }()
	waitReady(t, cfg.Listen)
	cancel()
	<-done

	desk := countingDesktop{sent: make(chan string, 4)}
	cfg.Desktop, cfg.SafeMode = desk, true
	for run := 0; run < 2; run++ {
		ctx, cancel := context.WithCancel(context.Background())
		go func() { done <- Serve(ctx, cfg, log) }()
		ready := waitReady(t, cfg.Listen)
		if !strings.Contains(ready["safeMode"].(string), "read-only") {
			t.Fatalf("ready = %v", ready)
		}
		code, body, _ := get(cfg.Listen, "/api/daemon")
		if code != http.StatusUnauthorized && (code != 200 || body["data"].(map[string]any)["safeMode"] != true) {
			t.Fatalf("/api/daemon = %d %v", code, body)
		}
		cancel()
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if len(desk.sent) != 1 {
		t.Fatalf("notified %d times", len(desk.sent))
	}
	// The next normal run ingests the spooled safe-mode event and clears the marker
	cfg.SafeMode, cfg.Desktop = false, quietDesktop{}
	ctx, cancel = context.WithCancel(context.Background())
	go func() { done <- Serve(ctx, cfg, log) }()
	waitReady(t, cfg.Listen)
	cancel()
	<-done
	if _, err := os.Stat(cfg.Lifecycle.SafeMarker()); !os.IsNotExist(err) {
		t.Fatal("safe marker left after a normal run")
	}
	st, err := store.OpenReadOnly(context.Background(), store.DBPath(cfg.DataDir))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	evs, err := st.QueryEvents(context.Background(), store.EventQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, e := range evs {
		found = found || e.Type == "lifecycle.safe_mode"
	}
	if !found {
		t.Fatal("safe-mode event not ingested")
	}
}

func TestSafeModeWithoutADatabaseStillAnswersHealth(t *testing.T) {
	cfg := testConfig(t)
	cfg.Listen, cfg.SafeMode = freeAddr(t), true
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil))) }()
	ready := waitReady(t, cfg.Listen)
	if !strings.Contains(ready["safeMode"].(string), "store unreadable") {
		t.Fatalf("ready = %v", ready)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
