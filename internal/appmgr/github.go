package appmgr

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/hxapp"
)

// Every network call is bounded in time and size; an AppImage is the only large body
const (
	requestTimeout  = 30 * time.Second
	downloadTimeout = 20 * time.Minute
	maxReleaseJSON  = 4 << 20
	maxSums         = 1 << 20
	maxScript       = 512 << 10
	maxAppImage     = 2 << 30
)

// Release is the part of a GitHub release the manager reads
type Release struct {
	Tag        string  `json:"tag_name"`
	Prerelease bool    `json:"prerelease,omitempty"`
	Draft      bool    `json:"draft,omitempty"`
	HTMLURL    string  `json:"html_url,omitempty"`
	Assets     []Asset `json:"assets"`
}

// Asset is one release file; Digest is "sha256:<hex>" when GitHub computed it
type Asset struct {
	Name   string `json:"name"`
	URL    string `json:"browser_download_url"`
	Size   int64  `json:"size"`
	Digest string `json:"digest,omitempty"`
}

// Version is the tag without its leading v
func (r Release) Version() string { return strings.TrimLeft(r.Tag, "vV") }

func (r Release) asset(name string) (Asset, bool) {
	for _, a := range r.Assets {
		if a.Name == name {
			return a, true
		}
	}
	return Asset{}, false
}

// match picks the asset the glob names; more than one match is an error, not a guess
func (r Release) match(glob string) (Asset, error) {
	var found []Asset
	for _, a := range r.Assets {
		if ok, _ := path.Match(glob, a.Name); ok {
			found = append(found, a)
		}
	}
	switch len(found) {
	case 0:
		return Asset{}, fmt.Errorf("release %s has no asset matching %s", r.Tag, glob)
	case 1:
		return found[0], nil
	}
	return Asset{}, fmt.Errorf("release %s has %d assets matching %s", r.Tag, len(found), glob)
}

// RateLimitError is GitHub refusing for now; Reset is when it said to come back
type RateLimitError struct{ Reset time.Time }

func (e RateLimitError) Error() string {
	if e.Reset.IsZero() {
		return "GitHub rate limit reached; try later or set HX_WEBX_GITHUB_TOKEN"
	}
	return "GitHub rate limit reached until " + e.Reset.Format(time.RFC3339) + "; set HX_WEBX_GITHUB_TOKEN for a higher limit"
}

// fetchRelease asks for the newest release with the cached ETag, so an unchanged release is a 304 that costs no quota
func (m *Manager) fetchRelease(ctx context.Context, gh hxapp.GitHub, etag string, cached []byte) (Release, []byte, string, error) {
	u := strings.TrimRight(m.cfg.GitHub.API, "/") + "/repos/" + gh.Repo + "/releases/latest"
	if gh.Prerelease {
		u = strings.TrimRight(m.cfg.GitHub.API, "/") + "/repos/" + gh.Repo + "/releases?per_page=10"
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return Release{}, nil, "", err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("User-Agent", "hx-webxd")
	if m.cfg.GitHub.Token != "" {
		req.Header.Set("Authorization", "Bearer "+m.cfg.GitHub.Token)
	}
	if etag != "" && len(cached) > 0 {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := m.cfg.GitHub.Client.Do(req)
	if err != nil {
		return Release{}, nil, "", fmt.Errorf("GitHub %s: %w", gh.Repo, err)
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotModified:
		var rel Release
		if err := json.Unmarshal(cached, &rel); err != nil {
			return Release{}, nil, "", fmt.Errorf("cached release of %s: %w", gh.Repo, err)
		}
		return rel, cached, etag, nil
	case resp.StatusCode == http.StatusTooManyRequests || (resp.StatusCode == http.StatusForbidden && resp.Header.Get("X-RateLimit-Remaining") == "0"):
		return Release{}, nil, "", rateLimit(resp.Header, m.cfg.Now())
	case resp.StatusCode == http.StatusNotFound:
		return Release{}, nil, "", fmt.Errorf("%s has no published release", gh.Repo)
	case resp.StatusCode != http.StatusOK:
		return Release{}, nil, "", fmt.Errorf("GitHub %s: HTTP %d", gh.Repo, resp.StatusCode)
	}
	body, err := readLimited(resp.Body, maxReleaseJSON)
	if err != nil {
		return Release{}, nil, "", fmt.Errorf("GitHub %s: %w", gh.Repo, err)
	}
	rel, err := decodeRelease(body, gh.Prerelease)
	if err != nil {
		return Release{}, nil, "", fmt.Errorf("GitHub %s: %w", gh.Repo, err)
	}
	keep, _ := json.Marshal(rel)
	return rel, keep, resp.Header.Get("ETag"), nil
}

func decodeRelease(body []byte, list bool) (Release, error) {
	if !list {
		var rel Release
		if err := json.Unmarshal(body, &rel); err != nil || rel.Tag == "" {
			return Release{}, errors.New("release answer has no tag_name")
		}
		return rel, nil
	}
	var rels []Release
	if err := json.Unmarshal(body, &rels); err != nil {
		return Release{}, errors.New("releases answer is not a list")
	}
	for _, r := range rels {
		if !r.Draft && r.Tag != "" {
			return r, nil
		}
	}
	return Release{}, errors.New("no published release")
}

func rateLimit(h http.Header, now time.Time) error {
	if s := h.Get("Retry-After"); s != "" {
		if n, err := strconv.Atoi(s); err == nil {
			return RateLimitError{Reset: now.Add(time.Duration(n) * time.Second)}
		}
	}
	if s := h.Get("X-RateLimit-Reset"); s != "" {
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			return RateLimitError{Reset: time.Unix(n, 0)}
		}
	}
	return RateLimitError{}
}

// readLimited fails instead of truncating when the body is larger than limit
func readLimited(r io.Reader, limit int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("answer larger than %d bytes", limit)
	}
	return b, nil
}

// download streams url into w, at most limit bytes and downloadTimeout long; the API token is never sent to asset hosts
func (m *Manager) download(ctx context.Context, rawURL string, w io.Writer, limit int64, timeout time.Duration) (int64, error) {
	if pu, err := url.Parse(rawURL); err != nil || (pu.Scheme != "https" && pu.Scheme != "http") {
		return 0, fmt.Errorf("asset url %q is not http(s)", rawURL)
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "hx-webxd")
	client := *m.cfg.GitHub.Client
	client.Timeout = 0
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("download %s: HTTP %d", path.Base(rawURL), resp.StatusCode)
	}
	if resp.ContentLength > limit {
		return 0, fmt.Errorf("download %s: %d bytes is over the %d limit", path.Base(rawURL), resp.ContentLength, limit)
	}
	n, err := io.Copy(w, io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return n, fmt.Errorf("download %s: %w", path.Base(rawURL), err)
	}
	if n > limit {
		return n, fmt.Errorf("download %s: over the %d byte limit", path.Base(rawURL), limit)
	}
	return n, nil
}

// expectedSum is the asset's sha256: GitHub's digest first, else the line for it in the sums asset; "" when the release publishes none
func (m *Manager) expectedSum(ctx context.Context, rel Release, gh hxapp.GitHub, a Asset) (string, error) {
	if d, ok := strings.CutPrefix(a.Digest, "sha256:"); ok && len(d) == 64 {
		return strings.ToLower(d), nil
	}
	if gh.Sums == "" {
		return "", nil
	}
	sa, ok := rel.asset(gh.Sums)
	if !ok {
		return "", fmt.Errorf("release %s has no %s", rel.Tag, gh.Sums)
	}
	var buf bytes.Buffer
	if _, err := m.download(ctx, sa.URL, &buf, maxSums, requestTimeout); err != nil {
		return "", err
	}
	sum, ok := parseSums(buf.Bytes())[a.Name]
	if !ok {
		return "", fmt.Errorf("%s does not list %s", gh.Sums, a.Name)
	}
	return sum, nil
}

// parseSums reads sha256sum output: "<hex>  <name>" or "<hex> *<name>"
func parseSums(b []byte) map[string]string {
	out := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(b))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) != 2 || len(f[0]) != 64 {
			continue
		}
		out[strings.TrimPrefix(f[1], "*")] = strings.ToLower(f[0])
	}
	return out
}
