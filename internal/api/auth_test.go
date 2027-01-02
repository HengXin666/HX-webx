package api

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGuardNoTokenBadTokenGoodTokenSession(t *testing.T) {
	h := newHarness(t)
	e := h.call("GET", "/api/services", nil, 401, remote)
	if !e.NeedLogin || e.Error != "未登录" {
		t.Fatalf("no credentials = %+v", e)
	}
	h.call("GET", "/proxy/x/", nil, 401, remote)
	h.call("GET", "/api/services", nil, 401, remote, withHeader("Authorization", "Bearer hxw_wrong"))
	h.call("GET", "/api/services", nil, 200, remote, withHeader("Authorization", "Bearer "+h.srv.auth.AgentToken()))
	h.call("GET", "/api/services", nil, 200, remote, withHeader("Authorization", "bearer "+h.srv.auth.desktop))

	// Login endpoints and health stay public
	st := decode[map[string]any](t, h.call("GET", "/api/auth/status", nil, 200, remote).Data)
	if st["authenticated"] != false || st["local"] != false {
		t.Fatalf("status = %v", st)
	}
	h.call("POST", "/api/auth/login", map[string]any{"username": "owner", "password": "wrong"}, 401, remote)
	h.call("POST", "/api/auth/login", map[string]any{"username": "owner"}, 400, remote)
	w := h.do("POST", "/api/auth/login", map[string]any{"username": "owner", "password": h.password}, remote)
	if w.Code != 200 {
		t.Fatalf("login = %d %s", w.Code, w.Body.String())
	}
	var session *http.Cookie
	for _, c := range w.Result().Cookies() {
		if c.Name == SessionCookie {
			session = c
		}
	}
	if session == nil || !session.HttpOnly || session.MaxAge <= 0 {
		t.Fatalf("session cookie = %+v", session)
	}
	withSession := func(r *http.Request) { r.AddCookie(&http.Cookie{Name: SessionCookie, Value: session.Value}) }
	h.call("GET", "/api/services", nil, 200, remote, withSession)
	st = decode[map[string]any](t, h.call("GET", "/api/auth/status", nil, 200, remote, withSession).Data)
	if st["authenticated"] != true || st["username"] != "owner" {
		t.Fatalf("status with session = %v", st)
	}
	tampered := func(r *http.Request) { r.AddCookie(&http.Cookie{Name: SessionCookie, Value: session.Value + "x"}) }
	h.call("GET", "/api/services", nil, 401, remote, tampered)
	if h.srv.auth.VerifySession(session.Value, time.Now().Add(8*24*time.Hour)) {
		t.Fatal("a session outlived its ttl")
	}
	// A local peer needs nothing, as on the Node panel
	h.call("GET", "/api/services", nil, 200, local)
}

func TestLoginThrottleAndEvents(t *testing.T) {
	h := newHarness(t)
	for i := 0; i < 5; i++ {
		h.call("POST", "/api/auth/login", map[string]any{"username": "owner", "password": "nope"}, 401, remote)
	}
	w := h.do("POST", "/api/auth/login", map[string]any{"username": "owner", "password": h.password}, remote)
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") == "" {
		t.Fatalf("throttle = %d %v", w.Code, w.Header())
	}
	evs := decode[map[string]any](t, h.call("GET", "/api/ops/events?level=warn", nil, 200).Data)["events"].([]any)
	if len(evs) != 5 || evs[0].(map[string]any)["type"] != "auth.login_failed" {
		t.Fatalf("events = %v", evs)
	}
}

func TestSessionSignedByNodeFormatVerifies(t *testing.T) {
	h := newHarness(t)
	// base64url({"u":"owner","exp":...}).hmac, the same layout auth.ts issues
	tok := h.srv.auth.IssueSession(time.Now())
	body, sig, _ := strings.Cut(tok, ".")
	if strings.ContainsAny(body+sig, "+/=") || !h.srv.auth.VerifySession(body+"."+sig, time.Now()) {
		t.Fatalf("token %q is not base64url", tok)
	}
}

// Real connections: a loopback TCP client and a Unix socket client of this user are local, as PeerContext sees them
func TestRealPeersAreLocal(t *testing.T) {
	if _, err := os.Stat("/proc/net/tcp"); err != nil {
		t.Skip("no /proc/net/tcp")
	}
	h := newHarness(t)
	srv := httptest.NewUnstartedServer(h.h)
	srv.Config.ConnContext = PeerContext
	srv.Start()
	defer srv.Close()
	res, err := http.Get(srv.URL + "/api/services")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("loopback peer of this user = %d", res.StatusCode)
	}

	sock := filepath.Join(t.TempDir(), "d.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	us := &http.Server{Handler: h.h, ConnContext: PeerContext}
	go us.Serve(ln)
	defer us.Close()
	c := http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", sock)
	}}}
	res, err = c.Get("http://unix/api/services")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("socket peer = %d", res.StatusCode)
	}
}

func TestLoadAuthWritesTokenFilesPrivately(t *testing.T) {
	dir := t.TempDir()
	h := newHarness(t)
	files := Files{AgentToken: filepath.Join(dir, "cfg", "agent-token"), DesktopToken: filepath.Join(dir, "run", "token")}
	a, note, err := LoadAuth(context.Background(), h.st, files, true)
	if err != nil || note != "" {
		t.Fatalf("load = %v %q", err, note)
	}
	for path, want := range map[string]string{files.AgentToken: a.AgentToken(), files.DesktopToken: a.desktop} {
		fi, err := os.Stat(path)
		if err != nil || fi.Mode().Perm() != 0o600 {
			t.Fatalf("%s mode = %v %v", path, fi, err)
		}
		b, _ := os.ReadFile(path)
		if strings.TrimSpace(string(b)) != want {
			t.Fatalf("%s holds the wrong token", path)
		}
		if d, _ := os.Stat(filepath.Dir(path)); d.Mode().Perm() != 0o700 {
			t.Fatalf("%s dir mode = %v", path, d.Mode())
		}
	}
	if a.VerifyToken(a.desktop) != viaDesktop || a.VerifyToken(a.AgentToken()) != viaAgent {
		t.Fatal("tokens from the files do not verify")
	}
}
