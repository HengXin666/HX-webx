package api

import (
	"bufio"
	"context"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"syscall"
)

const (
	viaAgent   = "agent"
	viaDesktop = "desktop"
	viaSession = "session"
	// viaLocal is a connection from a process of this user, or of root, on this machine
	viaLocal = "local"
)

type peerKey struct{}

// peer is what the connection says about who is on the other end
type peer struct {
	local bool
	uid   int
}

// PeerContext is http.Server.ConnContext: a Unix socket peer is known by SO_PEERCRED, a loopback TCP peer by the owner of its socket in /proc/net/tcp
func PeerContext(ctx context.Context, c net.Conn) context.Context {
	p := peer{uid: -1}
	switch conn := c.(type) {
	case *net.UnixConn:
		if raw, err := conn.SyscallConn(); err == nil {
			_ = raw.Control(func(fd uintptr) {
				if cred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED); err == nil {
					p.uid = int(cred.Uid)
				}
			})
		}
	case *net.TCPConn:
		remote, ok := conn.RemoteAddr().(*net.TCPAddr)
		if ok && remote.IP.IsLoopback() {
			p.uid = socketOwner(remote)
		}
	}
	// Root can read the token files anyway, so trusting it gives nothing away
	p.local = p.uid >= 0 && (p.uid == os.Getuid() || p.uid == 0)
	return context.WithValue(ctx, peerKey{}, p)
}

// socketOwner finds the uid owning the socket bound to addr, the client end of a loopback connection, or -1
func socketOwner(addr *net.TCPAddr) int {
	want := procAddr(addr)
	mapped := want
	if v4 := addr.IP.To4(); v4 != nil {
		mapped = "0000000000000000FFFF0000" + want
	}
	for _, file := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		if uid := scanProcNet(file, func(f []string) bool { return f[1] == want || f[1] == mapped }, 7); uid >= 0 {
			return uid
		}
	}
	return -1
}

// procAddr writes addr the way /proc/net/tcp does: the IP in host byte order per 32-bit word, then the port
func procAddr(addr *net.TCPAddr) string {
	ip := addr.IP.To4()
	if ip == nil {
		ip = addr.IP.To16()
	}
	var b strings.Builder
	for i := 0; i < len(ip); i += 4 {
		w := []byte{ip[i+3], ip[i+2], ip[i+1], ip[i]}
		b.WriteString(strings.ToUpper(hex.EncodeToString(w)))
	}
	return fmt.Sprintf("%s:%04X", b.String(), addr.Port)
}

// scanProcNet returns the integer in column col of the first line match accepts, or -1
func scanProcNet(file string, match func([]string) bool, col int) int {
	f, err := os.Open(file)
	if err != nil {
		return -1
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Scan()
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) > col && match(fields) {
			if n, err := strconv.Atoi(fields[col]); err == nil {
				return n
			}
		}
	}
	return -1
}

func peerOf(r *http.Request) peer {
	p, ok := r.Context().Value(peerKey{}).(peer)
	if !ok {
		return peer{uid: -1}
	}
	return p
}

func cookie(r *http.Request, name string) string {
	c, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return c.Value
}

func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

// authenticate names how the request proves itself: a token, a session, a local peer, or "" for nothing
func (s *Server) authenticate(r *http.Request) string {
	if via := s.auth.VerifyToken(bearer(r)); via != "" {
		return via
	}
	if s.auth.VerifySession(cookie(r, SessionCookie), s.now()) {
		return viaSession
	}
	if peerOf(r).local {
		return viaLocal
	}
	return ""
}

// passwordSession is a request from a password login: a valid session and neither Authorization nor x-api-key
func (s *Server) passwordSession(r *http.Request) bool {
	if r.Header.Get("Authorization") != "" || r.Header.Get("X-Api-Key") != "" {
		return false
	}
	return s.auth.VerifySession(cookie(r, SessionCookie), s.now())
}

// guarded is everything under /api and /proxy except the login endpoints: a route added later is guarded without being listed
func guarded(path string) bool {
	if path == "/api/auth" || strings.HasPrefix(path, "/api/auth/") {
		return false
	}
	for _, p := range []string{"/api", "/proxy"} {
		if path == p || strings.HasPrefix(path, p+"/") {
			return true
		}
	}
	return false
}

func (s *Server) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.auth.Enabled && guarded(r.URL.Path) && s.authenticate(r) == "" {
			writeRaw(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "未登录", "needLogin": true})
			return
		}
		next.ServeHTTP(w, r)
	})
}
