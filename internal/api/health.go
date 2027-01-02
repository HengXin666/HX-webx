package api

import (
	"context"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/HengXin666/HX-webx/internal/service"
)

const (
	// checkCooldown is how old a probe may be before a read probes again; probes run on demand, never on a timer
	checkCooldown = 3 * time.Second
	// stoppedCooldown spaces probes of a service the owner stopped, which do not count as failures
	stoppedCooldown = 60 * time.Second
	probeTimeout    = 2 * time.Second
	probeParallel   = 8
)

// probe is one service's last health check; base is the address that answered, reused by the proxy
type probe struct {
	online    bool
	checkedAt time.Time
	failCount int
	base      string
}

// Health probes services' health paths; a loopback host is tried on IPv4 and IPv6, since a dev server often binds one
type Health struct {
	mu     sync.Mutex
	m      map[service.Name]probe
	client *http.Client
	now    func() time.Time
}

func newHealth(now func() time.Time) *Health {
	tr := &http.Transport{DisableKeepAlives: true, DialContext: (&net.Dialer{Timeout: probeTimeout}).DialContext}
	return &Health{m: map[service.Name]probe{}, now: now, client: &http.Client{Transport: tr, Timeout: probeTimeout}}
}

func (h *Health) get(n service.Name) probe {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.m[n]
}

func (h *Health) forget(n service.Name) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.m, n)
}

// bases are the addresses a service may answer on, the one that answered last first
func bases(s service.Service, last string) []string {
	hosts := []string{s.Host}
	switch s.Host {
	case "", "localhost", "127.0.0.1", "::1", "0.0.0.0", "::":
		hosts = []string{"127.0.0.1", "::1"}
	}
	var out []string
	if last != "" {
		out = append(out, last)
	}
	for _, h := range hosts {
		b := string(s.Protocol) + "://" + net.JoinHostPort(h, strconv.Itoa(int(s.Port)))
		if b != last {
			out = append(out, b)
		}
	}
	return out
}

func healthPath(s service.Service) string {
	p := s.HealthPath
	if p == "" {
		p = "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return p
}

// check probes one service now; quiet (the owner stopped it) keeps failures from counting
func (h *Health) check(ctx context.Context, s service.Service, quiet bool) probe {
	prev := h.get(s.Name)
	p := probe{checkedAt: h.now(), failCount: prev.failCount}
	for _, b := range bases(s, prev.base) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, b+healthPath(s), nil)
		if err != nil {
			continue
		}
		req.Header.Set("Accept", "*/*")
		res, err := h.client.Do(req)
		if err != nil {
			continue
		}
		res.Body.Close()
		if res.StatusCode >= 200 && res.StatusCode < 400 {
			p.online, p.base = true, b
			break
		}
	}
	switch {
	case p.online:
		p.failCount = 0
	case !quiet:
		p.failCount++
	}
	if p.base == "" {
		p.base = prev.base
	}
	h.mu.Lock()
	h.m[s.Name] = p
	h.mu.Unlock()
	return p
}

// checkMany refreshes every probe older than its cooldown, a few at a time
func (h *Health) checkMany(ctx context.Context, svcs []service.Service, stopped func(service.Name) bool) {
	sem := make(chan struct{}, probeParallel)
	var wg sync.WaitGroup
	now := h.now()
	for _, s := range svcs {
		quiet := stopped != nil && stopped(s.Name)
		cool := checkCooldown
		if quiet {
			cool = stoppedCooldown
		}
		if p := h.get(s.Name); !p.checkedAt.IsZero() && now.Sub(p.checkedAt) < cool {
			continue
		}
		wg.Add(1)
		sem <- struct{}{}
		go func(s service.Service) {
			defer func() { <-sem; wg.Done() }()
			h.check(ctx, s, quiet)
		}(s)
	}
	wg.Wait()
}

// base is where the proxy sends a service's traffic: the address that last answered, else the first candidate
func (h *Health) base(s service.Service) string {
	if p := h.get(s.Name); p.base != "" {
		return p.base
	}
	return bases(s, "")[0]
}
