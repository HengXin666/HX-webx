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
)

type quietDesktop struct{}

func (quietDesktop) Send(context.Context, string, string, string) error { return nil }
func (quietDesktop) Available() (bool, string)                          { return true, "" }

func TestServeAnswersTheAPIOnLoopbackAndSocket(t *testing.T) {
	dir := t.TempDir()
	addr := freeAddr(t)
	cfg := Config{
		DataDir: filepath.Join(dir, "data"), Listen: addr, Socket: filepath.Join(dir, "run", "hx-webxd.sock"), KillEnabled: true,
		Tokens:  api.Files{AgentToken: filepath.Join(dir, "cfg", "agent-token"), DesktopToken: filepath.Join(dir, "run", "token"), InitialPassword: filepath.Join(dir, "cfg", "INITIAL-PASSWORD.txt")},
		Desktop: quietDesktop{},
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- Serve(ctx, cfg, slog.New(slog.NewTextHandler(io.Discard, nil))) }()
	for i := 0; ; i++ {
		if code, _, _ := get(addr, "/health/ready"); code == http.StatusOK {
			break
		}
		if i > 250 {
			t.Fatal("never ready")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if code, body, err := get(addr, "/api/services"); err != nil || code != 200 || body["ok"] != true {
		t.Fatalf("loopback /api/services = %d %v %v", code, body, err)
	}
	for _, p := range []string{cfg.Tokens.AgentToken, cfg.Tokens.DesktopToken, cfg.Tokens.InitialPassword, cfg.Socket} {
		fi, err := os.Stat(p)
		if err != nil || fi.Mode().Perm() != 0o600 {
			t.Fatalf("%s = %v %v", p, fi, err)
		}
	}
	tok, _ := os.ReadFile(cfg.Tokens.AgentToken)
	c := http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", cfg.Socket)
	}}}
	req, _ := http.NewRequest("GET", "http://unix/api/info", nil)
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(tok)))
	res, err := c.Do(req)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("socket /api/info = %v %v", res, err)
	}
	res.Body.Close()
	cancel()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(cfg.Socket); !os.IsNotExist(err) {
		t.Fatal("socket left behind")
	}
}
