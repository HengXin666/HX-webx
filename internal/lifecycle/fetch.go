package lifecycle

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

// maxBinary bounds a download; the daemon is a few tens of MB
const maxBinary = 256 << 20

var sumRE = regexp.MustCompile(`^[0-9a-f]{64}$`)

func isURL(s string) bool { return strings.HasPrefix(s, "https://") || strings.HasPrefix(s, "http://") }

// open reads a local file or an http(s) URL
func open(ctx context.Context, client *http.Client, from string) (io.ReadCloser, error) {
	if !isURL(from) {
		return os.Open(from)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, from, nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("GET %s: %s", from, res.Status)
	}
	return res.Body, nil
}

// expectedSum is the --sha256 value, else the first field of the <from>.sha256 sidecar; an upgrade never runs unverified
func expectedSum(ctx context.Context, client *http.Client, from, given string) (string, error) {
	sum := strings.ToLower(strings.TrimSpace(given))
	if sum == "" {
		r, err := open(ctx, client, from+".sha256")
		if err != nil {
			return "", fmt.Errorf("no --sha256 and no %s.sha256: %w", from, err)
		}
		b, err := io.ReadAll(io.LimitReader(r, 4096))
		r.Close()
		if err != nil {
			return "", err
		}
		if f := strings.Fields(string(b)); len(f) > 0 {
			sum = strings.ToLower(f[0])
		}
	}
	if !sumRE.MatchString(sum) {
		return "", errors.New("sha256 must be 64 hex digits")
	}
	return sum, nil
}

// fetch copies from into dst and checks its SHA-256
func fetch(ctx context.Context, from, dst, want string) error {
	client := &http.Client{Timeout: 10 * time.Minute}
	sum, err := expectedSum(ctx, client, from, want)
	if err != nil {
		return err
	}
	r, err := open(ctx, client, from)
	if err != nil {
		return err
	}
	defer r.Close()
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o755)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, maxBinary+1))
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if n > maxBinary {
		return fmt.Errorf("%s is larger than %d MB", from, maxBinary>>20)
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != sum {
		return fmt.Errorf("checksum mismatch: got %s, want %s", got, sum)
	}
	return nil
}
