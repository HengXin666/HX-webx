package daemon

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/store"
)

func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().String()
}

func get(addr, path string) (int, map[string]any, error) {
	res, err := http.Get("http://" + addr + path)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	var body map[string]any
	err = json.NewDecoder(res.Body).Decode(&body)
	return res.StatusCode, body, err
}

func TestServeAnswersHealthAndStopsCleanly(t *testing.T) {
	addr, dir := freeAddr(t), t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- Serve(ctx, Config{DataDir: dir, Listen: addr}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	}()

	var ready map[string]any
	deadline := time.Now().Add(5 * time.Second)
	for {
		code, body, err := get(addr, "/health/ready")
		if err == nil && code == http.StatusOK {
			ready = body
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("never ready: %d %v", code, err)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if ready["ready"] != true || ready["schema"] != float64(store.LatestVersion()) || ready["readOnly"] != nil {
		t.Fatalf("ready = %v", ready)
	}
	if code, body, err := get(addr, "/health/live"); err != nil || code != http.StatusOK || body["live"] != true {
		t.Fatalf("live = %d %v %v", code, body, err)
	}
	if res, err := http.Post("http://"+addr+"/health/live", "text/plain", nil); err != nil || res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("POST answered %v %v", res, err)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("serve returned %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("serve did not stop")
	}
	if _, _, err := get(addr, "/health/live"); err == nil {
		t.Fatal("still listening after stop")
	}
}

func TestSecondServeOnTheSameDataDirRefuses(t *testing.T) {
	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	addr := freeAddr(t)
	go Serve(ctx, Config{DataDir: dir, Listen: addr}, log)
	for i := 0; i < 250; i++ {
		if code, _, _ := get(addr, "/health/ready"); code == http.StatusOK {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := Serve(ctx, Config{DataDir: dir, Listen: freeAddr(t)}, log); err == nil {
		t.Fatal("a second daemon started on a held data dir")
	}
}
