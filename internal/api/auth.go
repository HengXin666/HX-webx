package api

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/scrypt"

	"github.com/HengXin666/HX-webx/internal/secret"
	"github.com/HengXin666/HX-webx/internal/store"
)

// SessionCookie is the Node server's cookie name, so a session signed before the switch keeps working
const SessionCookie = "hxwebx_session"

const sessionTTL = 7 * 24 * time.Hour

// Auth checks the owner's password, signs stateless sessions and knows the two bearer tokens: the agent token scripts use and
// the desktop token this run wrote for local clients
type Auth struct {
	// Enabled false lets every request through; it is the HX_WEBX_AUTH=off escape hatch
	Enabled bool
	login   secret.Auth
	desktop string

	mu       sync.Mutex
	failures map[string]failure
}

type failure struct {
	count  int
	lastAt time.Time
}

// Files are where the tokens are written, each 0600 in a 0700 dir; an empty path writes nothing
type Files struct {
	AgentToken   string
	DesktopToken string
	// InitialPassword receives a first run's generated password, the only place it is ever shown
	InitialPassword string
}

// LoadAuth reads the stored login, creating one on the first run, then writes the token files
func LoadAuth(ctx context.Context, st *store.Store, files Files, enabled bool) (*Auth, string, error) {
	a, err := st.Auth(ctx)
	if err != nil {
		return nil, "", err
	}
	note := ""
	if a == nil {
		created, password, err := newLogin()
		if err != nil {
			return nil, "", err
		}
		if err := st.Apply(ctx, store.Batch{Auth: &created}); err != nil {
			return nil, "", err
		}
		a = &created
		if password != "" && files.InitialPassword != "" {
			body := fmt.Sprintf("HX-WebX 初始口令 (读完后请删除本文件)\n\n用户: %s\n口令: %s\n", created.Username, password)
			if err := writeSecretFile(files.InitialPassword, body); err != nil {
				return nil, "", err
			}
			note = files.InitialPassword
		}
	}
	desktop, err := randomHex(24)
	if err != nil {
		return nil, "", err
	}
	au := &Auth{Enabled: enabled, login: *a, desktop: "hxd_" + desktop, failures: map[string]failure{}}
	if files.AgentToken != "" {
		if err := writeSecretFile(files.AgentToken, a.AgentToken+"\n"); err != nil {
			return nil, "", err
		}
	}
	if files.DesktopToken != "" {
		if err := writeSecretFile(files.DesktopToken, au.desktop+"\n"); err != nil {
			return nil, "", err
		}
	}
	return au, note, nil
}

// NewAuth is for tests and callers that hold the login already
func NewAuth(login secret.Auth, desktopToken string, enabled bool) *Auth {
	return &Auth{Enabled: enabled, login: login, desktop: desktopToken, failures: map[string]failure{}}
}

func newLogin() (secret.Auth, string, error) {
	user := os.Getenv("HX_WEBX_AUTH_USER")
	if user == "" {
		user = "admin"
	}
	password, generated := os.Getenv("HX_WEBX_AUTH_PASSWORD"), ""
	if password == "" {
		p, err := readablePassword()
		if err != nil {
			return secret.Auth{}, "", err
		}
		password, generated = p, p
	}
	a, err := HashLogin(user, password)
	return a, generated, err
}

// HashLogin builds a stored login with a fresh salt, session key and agent token
func HashLogin(user, password string) (secret.Auth, error) {
	a := secret.Auth{Username: user, Salt: make([]byte, 16), Secret: make([]byte, 32), CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if _, err := rand.Read(a.Salt); err != nil {
		return a, err
	}
	if _, err := rand.Read(a.Secret); err != nil {
		return a, err
	}
	tok, err := randomHex(24)
	if err != nil {
		return a, err
	}
	a.AgentToken = "hxw_" + tok
	a.Hash, err = hashPassword(password, a.Salt)
	return a, err
}

// hashPassword matches Node's scryptSync(password, salt, 32): N=16384, r=8, p=1. Each call takes 16 MB of scratch,
// handed back to the OS at once so a rare login does not stay in the idle footprint
func hashPassword(password string, salt []byte) ([]byte, error) {
	defer debug.FreeOSMemory()
	return scrypt.Key([]byte(password), salt, 16384, 8, 1, 32)
}

func readablePassword() (string, error) {
	const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
	b := make([]byte, 20)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	var out strings.Builder
	for i, c := range b {
		if i > 0 && i%5 == 0 {
			out.WriteByte('-')
		}
		out.WriteByte(alphabet[int(c)%len(alphabet)])
	}
	return out.String(), nil
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func writeSecretFile(path, body string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(body), 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (a *Auth) Username() string { return a.login.Username }

// AgentToken is stripped from proxied requests; it is never sent downstream
func (a *Auth) AgentToken() string { return a.login.AgentToken }

// VerifyPassword spends the same scrypt work on a wrong user name
func (a *Auth) VerifyPassword(user, password string) bool {
	got, err := hashPassword(password, a.login.Salt)
	if err != nil || user != a.login.Username {
		return false
	}
	return subtle.ConstantTimeCompare(got, a.login.Hash) == 1
}

type sessionPayload struct {
	U   string `json:"u"`
	Exp int64  `json:"exp"`
}

var b64 = base64.RawURLEncoding

func (a *Auth) sign(body string) []byte {
	m := hmac.New(sha256.New, a.login.Secret)
	m.Write([]byte(body))
	return m.Sum(nil)
}

// IssueSession signs base64url(payload).base64url(hmac), the Node format
func (a *Auth) IssueSession(now time.Time) string {
	p, _ := json.Marshal(sessionPayload{U: a.login.Username, Exp: now.Add(sessionTTL).UnixMilli()})
	body := b64.EncodeToString(p)
	return body + "." + b64.EncodeToString(a.sign(body))
}

func (a *Auth) VerifySession(token string, now time.Time) bool {
	body, sig, ok := strings.Cut(token, ".")
	if !ok || body == "" || sig == "" {
		return false
	}
	got, err := b64.DecodeString(strings.TrimRight(sig, "="))
	if err != nil || !hmac.Equal(got, a.sign(body)) {
		return false
	}
	raw, err := b64.DecodeString(strings.TrimRight(body, "="))
	if err != nil {
		return false
	}
	var p sessionPayload
	return json.Unmarshal(raw, &p) == nil && p.Exp > now.UnixMilli()
}

// VerifyToken names the bearer token's holder, or returns "" for anything else
func (a *Auth) VerifyToken(token string) string {
	switch {
	case token == "":
		return ""
	case subtle.ConstantTimeCompare([]byte(token), []byte(a.login.AgentToken)) == 1:
		return viaAgent
	case a.desktop != "" && subtle.ConstantTimeCompare([]byte(token), []byte(a.desktop)) == 1:
		return viaDesktop
	}
	return ""
}

// ownToken is a token this daemon issued; the proxy never forwards one
func (a *Auth) ownToken(token string) bool { return a.VerifyToken(token) != "" }

// throttle is how long key must wait after repeated failures: nothing for 5, then a second more per failure, at most 10s
func (a *Auth) throttle(key string, now time.Time) time.Duration {
	a.mu.Lock()
	defer a.mu.Unlock()
	f, ok := a.failures[key]
	if !ok {
		return 0
	}
	if now.Sub(f.lastAt) > 5*time.Minute {
		delete(a.failures, key)
		return 0
	}
	if f.count < 5 {
		return 0
	}
	return min(10*time.Second, time.Duration(f.count-4)*time.Second)
}

func (a *Auth) noteFailure(key string, now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	f := a.failures[key]
	if now.Sub(f.lastAt) > 5*time.Minute {
		f.count = 0
	}
	a.failures[key] = failure{count: f.count + 1, lastAt: now}
}

func (a *Auth) noteSuccess(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.failures, key)
}
