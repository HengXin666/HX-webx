package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/secret"
)

const (
	ticketTTL    = time.Hour
	loginTimeout = 8 * time.Second
)

// broker logs in to form-login services on the browser's behalf and keeps the session cookie server side;
// concurrent first requests share one login, and a 401 or 403 downstream drops the ticket
type broker struct {
	mu      sync.Mutex
	tickets map[string]ticket
	flights map[string]*flight
	client  *http.Client
}

type ticket struct {
	cookie string
	at     time.Time
}

type flight struct {
	done   chan struct{}
	cookie string
}

func newBroker() *broker {
	return &broker{tickets: map[string]ticket{}, flights: map[string]*flight{},
		client: &http.Client{Timeout: loginTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func (b *broker) invalidate(name string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	delete(b.tickets, name)
}

func (b *broker) stats(now time.Time) []map[string]any {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := []map[string]any{}
	for name, t := range b.tickets {
		out = append(out, map[string]any{"service": name, "ageMs": now.Sub(t.at).Milliseconds()})
	}
	return out
}

// ticket returns the cookie header to inject, logging in when none is cached; "" when the login failed
func (b *broker) ticket(ctx context.Context, name string, c secret.FormLogin, base string) string {
	b.mu.Lock()
	if t, ok := b.tickets[name]; ok && time.Since(t.at) < ticketTTL {
		b.mu.Unlock()
		return t.cookie
	}
	if f, ok := b.flights[name]; ok {
		b.mu.Unlock()
		select {
		case <-f.done:
			return f.cookie
		case <-ctx.Done():
			return ""
		}
	}
	f := &flight{done: make(chan struct{})}
	b.flights[name] = f
	b.mu.Unlock()

	cookie, _ := b.login(ctx, c, base)
	b.mu.Lock()
	if cookie != "" {
		b.tickets[name] = ticket{cookie: cookie, at: time.Now()}
	}
	delete(b.flights, name)
	f.cookie = cookie
	close(f.done)
	b.mu.Unlock()
	return cookie
}

var failBody = regexp.MustCompile(`(?i)fails?\.?`)

func (b *broker) login(ctx context.Context, c secret.FormLogin, base string) (string, error) {
	method, ctype, body := c.Method, c.ContentType, c.Body
	if method == "" {
		method = http.MethodPost
	}
	if ctype == "" {
		ctype = "application/x-www-form-urlencoded"
	}
	if body == "" {
		body = "username={{username}}&password={{password}}"
	}
	body = strings.NewReplacer("{{username}}", url.QueryEscape(c.Username), "{{password}}", url.QueryEscape(c.Password)).Replace(body)
	var rd io.Reader
	if method == http.MethodPost {
		rd = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(base, "/")+c.LoginPath, rd)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", ctype)
	req.Header.Set("Referer", base)
	res, err := b.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	text, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return "", errors.New("login answered " + res.Status)
	}
	if failBody.Match([]byte(strings.TrimSpace(string(text)))) {
		return "", errors.New("login refused")
	}
	want := c.CookieName
	if want == "" {
		want = "SID"
	}
	var picked, any []string
	for _, ck := range res.Cookies() {
		pair := ck.Name + "=" + ck.Value
		any = append(any, pair)
		if ck.Name == want {
			picked = append(picked, pair)
		}
	}
	if len(picked) == 0 {
		picked = any
	}
	if len(picked) == 0 {
		return "", errors.New("login set no cookie")
	}
	return strings.Join(picked, "; "), nil
}
