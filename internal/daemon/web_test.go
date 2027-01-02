package daemon

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestServeWebRoot(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := Serve(context.Background(), Config{DataDir: t.TempDir(), Listen: freeAddr(t), WebRoot: t.TempDir()}, log); err == nil ||
		!strings.Contains(err.Error(), "index.html") {
		t.Fatalf("a web root without index.html: %v", err)
	}

	web := t.TempDir()
	if err := os.WriteFile(filepath.Join(web, "index.html"), []byte("<title>console</title>"), 0o644); err != nil {
		t.Fatal(err)
	}
	addr := freeAddr(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go Serve(ctx, Config{DataDir: t.TempDir(), Listen: addr, WebRoot: web}, log)
	for i := 0; i < 250; i++ {
		if code, _, _ := get(addr, "/health/ready"); code == http.StatusOK {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	for _, p := range []string{"/", "/services/hx-pxy/logs"} {
		res, err := http.Get("http://" + addr + p)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusOK || !strings.Contains(string(b), "console") || res.Header.Get("Cache-Control") != "no-cache" {
			t.Fatalf("%s = %d %q %q", p, res.StatusCode, b, res.Header.Get("Cache-Control"))
		}
	}
}
