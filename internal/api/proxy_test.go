package api

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/service"
	"github.com/HengXin666/HX-webx/internal/store"
)

// echo answers the headers it received as JSON
func echo(t *testing.T) (*httptest.Server, int) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"authorization": r.Header.Get("Authorization"), "cookie": r.Header.Get("Cookie"),
			"x-human": r.Header.Get("X-Human"), "x-api-token": r.Header.Get("X-Api-Token"), "for": r.Header.Get("X-HX-Webx-Proxied-For"),
		})
	}))
	t.Cleanup(srv.Close)
	return srv, srv.Listener.Addr().(*net.TCPAddr).Port
}

func (h *harness) setCredential(name string, c secret.Credential) {
	h.t.Helper()
	if err := h.st.Apply(h.t.Context(), store.Batch{Credentials: map[service.Name]secret.Credential{service.Name(name): c}}); err != nil {
		h.t.Fatal(err)
	}
}

func (h *harness) proxied(path string, opts ...reqOpt) map[string]string {
	h.t.Helper()
	w := h.do("GET", path, nil, opts...)
	if w.Code != 200 {
		h.t.Fatalf("proxy %s = %d %s", path, w.Code, w.Body.String())
	}
	var got map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &got)
	return got
}

func TestProxyInjectsCredentialsAndStripsOwnTokens(t *testing.T) {
	h := newHarness(t)
	_, port := echo(t)
	gen, _ := randomHex(6)
	for _, n := range []string{"bear", "basic", "hdr", "plain"} {
		h.call("POST", "/api/services", map[string]any{"name": n, "port": port}, 200)
	}
	h.setCredential("bear", secret.Bearer{Token: "tok-" + gen})
	h.setCredential("basic", secret.Basic{Username: "u", Password: "pw-" + gen})
	h.setCredential("hdr", secret.Header{Name: "X-Api-Token", Value: "hv-" + gen})
	agent := withHeader("Authorization", "Bearer "+h.srv.auth.AgentToken())

	if got := h.proxied("/proxy/bear/", remote, agent); got["authorization"] != "Bearer tok-"+gen || got["for"] != "bear" {
		t.Fatalf("bearer = %v", got)
	}
	if got := h.proxied("/proxy/basic/"); !strings.HasPrefix(got["authorization"], "Basic ") {
		t.Fatalf("basic = %v", got)
	}
	if got := h.proxied("/proxy/hdr/"); got["x-api-token"] != "hv-"+gen {
		t.Fatalf("header = %v", got)
	}
	// Our own agent token never goes downstream; a foreign Authorization does
	if got := h.proxied("/proxy/plain/", remote, agent); got["authorization"] != "" {
		t.Fatalf("agent token forwarded: %v", got)
	}
	if got := h.proxied("/proxy/plain/", local, withHeader("Authorization", "Bearer downstream-own")); got["authorization"] != "Bearer downstream-own" {
		t.Fatalf("foreign authorization dropped: %v", got)
	}
	// Our session cookie is stripped, the service's own cookies stay
	sess := h.srv.auth.IssueSession(h.srv.now())
	got := h.proxied("/proxy/plain/", remote, withHeader("Cookie", SessionCookie+"="+sess+"; theme=dark"))
	if got["cookie"] != "theme=dark" {
		t.Fatalf("cookie = %q", got["cookie"])
	}
}

func TestSessionOnlyHeaderReachesPasswordSessionsOnly(t *testing.T) {
	h := newHarness(t)
	_, port := echo(t)
	h.call("POST", "/api/services", map[string]any{"name": "bcp", "port": port}, 200)
	v, _ := randomHex(8)
	h.setCredential("bcp", secret.Header{Name: "X-Human", Value: v, SessionOnly: true})
	sess := withHeader("Cookie", SessionCookie+"="+h.srv.auth.IssueSession(h.srv.now()))
	if got := h.proxied("/proxy/bcp/", remote, sess); got["x-human"] != v {
		t.Fatalf("password session did not get the header: %v", got)
	}
	for name, opts := range map[string][]reqOpt{
		"agent token":           {remote, withHeader("Authorization", "Bearer "+h.srv.auth.AgentToken()), withHeader("X-Human", "forged")},
		"session with api key":  {remote, sess, withHeader("X-Api-Key", "k")},
		"local without session": {local, withHeader("X-Human", "forged")},
	} {
		if got := h.proxied("/proxy/bcp/", opts...); got["x-human"] != "" {
			t.Fatalf("%s got or forged the sessionOnly header: %v", name, got)
		}
	}
}

func TestFormLoginSharesOneTicketAndRenewsOn401(t *testing.T) {
	h := newHarness(t)
	var logins atomic.Int32
	var reject atomic.Bool
	pw, _ := randomHex(8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v2/auth/login" {
			_ = r.ParseForm()
			if r.Form.Get("password") != pw {
				w.Write([]byte("Fails."))
				return
			}
			logins.Add(1)
			http.SetCookie(w, &http.Cookie{Name: "SID", Value: "sid-" + string(rune('0'+logins.Load()))})
			w.Write([]byte("Ok."))
			return
		}
		if reject.Load() || !strings.HasPrefix(r.Header.Get("Cookie"), "SID=") {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Write([]byte(r.Header.Get("Cookie")))
	}))
	defer srv.Close()
	h.call("POST", "/api/services", map[string]any{"name": "qb", "port": srv.Listener.Addr().(*net.TCPAddr).Port}, 200)
	h.setCredential("qb", secret.FormLogin{LoginPath: "/api/v2/auth/login", Username: "admin", Password: pw})

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if w := h.do("GET", "/proxy/qb/api/v2/app/version", nil); w.Code != 200 || w.Body.String() != "SID=sid-1" {
				t.Errorf("proxied = %d %q", w.Code, w.Body.String())
			}
		}()
	}
	wg.Wait()
	if logins.Load() != 1 {
		t.Fatalf("logins = %d, want one shared login", logins.Load())
	}
	reject.Store(true)
	if w := h.do("GET", "/proxy/qb/x", nil); w.Code != 403 {
		t.Fatalf("rejected = %d", w.Code)
	}
	reject.Store(false)
	if w := h.do("GET", "/proxy/qb/x", nil); w.Body.String() != "SID=sid-2" {
		t.Fatalf("after 403 the ticket was not renewed: %q", w.Body.String())
	}
	cov := decode[map[string]any](t, h.call("GET", "/api/credentials/coverage", nil, 200).Data)
	if cov["configuredCount"] != float64(1) || strings.Contains(jsonText(cov), pw) {
		t.Fatalf("coverage = %v", cov)
	}
}

func TestProxyUnreachableAnswers502JSON(t *testing.T) {
	h := newHarness(t)
	h.call("POST", "/api/services", map[string]any{"name": "down", "port": freePort(t)}, 200)
	e := h.call("GET", "/proxy/down/", nil, 502)
	if !strings.HasPrefix(e.Error, "代理目标不可达: down") {
		t.Fatalf("502 = %q", e.Error)
	}
}

func TestCredentialRoutesNeverEchoSecrets(t *testing.T) {
	h := newHarness(t)
	v, _ := randomHex(10)
	h.call("PUT", "/api/credentials/svc", map[string]any{"type": "bearer", "token": v}, 200)
	h.call("PUT", "/api/credentials/svc", map[string]any{"token": v}, 400)
	h.call("PUT", "/api/credentials/svc", map[string]any{"type": "basic", "username": "u"}, 400)
	w := h.do("GET", "/api/credentials", nil)
	if strings.Contains(w.Body.String(), v) || !strings.Contains(w.Body.String(), "•") {
		t.Fatalf("list = %s", w.Body.String())
	}
	if d := decode[map[string]any](t, h.call("DELETE", "/api/credentials/svc", nil, 200).Data); d["removed"] != true {
		t.Fatalf("delete = %v", d)
	}
}
