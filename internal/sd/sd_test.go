package sd

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNotifyWritesToTheSocket(t *testing.T) {
	path := filepath.Join(t.TempDir(), "notify")
	conn, err := net.ListenUnixgram("unixgram", &net.UnixAddr{Name: path, Net: "unixgram"})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	t.Setenv("NOTIFY_SOCKET", path)
	if ok, err := Notify("READY=1\nSTATUS=up"); !ok || err != nil {
		t.Fatalf("Notify = %v, %v", ok, err)
	}
	buf := make([]byte, 64)
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, err := conn.Read(buf)
	if err != nil || string(buf[:n]) != "READY=1\nSTATUS=up" {
		t.Fatalf("read %q, %v", buf[:n], err)
	}
}

func TestNotifyWithoutSocketIsANoop(t *testing.T) {
	t.Setenv("NOTIFY_SOCKET", "")
	if ok, err := Notify("READY=1"); ok || err != nil {
		t.Fatalf("Notify = %v, %v", ok, err)
	}
	t.Setenv("NOTIFY_SOCKET", "relative")
	if _, err := Notify("READY=1"); err == nil {
		t.Fatal("relative path accepted")
	}
}

func TestNotifyAddrAbstract(t *testing.T) {
	a, err := notifyAddr("@hx/notify")
	if err != nil || a.Name != "\x00hx/notify" {
		t.Fatalf("addr = %q, %v", a.Name, err)
	}
}

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestWatchdog(t *testing.T) {
	for _, c := range []struct {
		env  map[string]string
		want time.Duration
		ok   bool
	}{
		{map[string]string{"WATCHDOG_USEC": "20000000"}, 20 * time.Second, true},
		{map[string]string{"WATCHDOG_USEC": "20000000", "WATCHDOG_PID": "42"}, 20 * time.Second, true},
		{map[string]string{"WATCHDOG_USEC": "20000000", "WATCHDOG_PID": "43"}, 0, false},
		{map[string]string{"WATCHDOG_USEC": "0"}, 0, false},
		{map[string]string{"WATCHDOG_USEC": "x"}, 0, false},
		{map[string]string{}, 0, false},
	} {
		got, ok := watchdog(env(c.env), 42)
		if got != c.want || ok != c.ok {
			t.Errorf("%v: got %v %v", c.env, got, ok)
		}
	}
}

func TestListenFDs(t *testing.T) {
	for _, c := range []struct {
		env   map[string]string
		n     int
		names string
	}{
		{map[string]string{"LISTEN_PID": "7", "LISTEN_FDS": "2", "LISTEN_FDNAMES": "tcp:unix"}, 2, "tcp,unix"},
		{map[string]string{"LISTEN_PID": "7", "LISTEN_FDS": "2"}, 2, "unknown,unknown"},
		{map[string]string{"LISTEN_PID": "7", "LISTEN_FDS": "2", "LISTEN_FDNAMES": "tcp"}, 2, "tcp,unknown"},
		{map[string]string{"LISTEN_PID": "8", "LISTEN_FDS": "2"}, 0, ""},
		{map[string]string{"LISTEN_PID": "7", "LISTEN_FDS": "0"}, 0, ""},
		{map[string]string{"LISTEN_FDS": "1"}, 0, ""},
	} {
		n, names := listenFDs(env(c.env), 7)
		if n != c.n || strings.Join(names, ",") != c.names {
			t.Errorf("%v: got %d %v", c.env, n, names)
		}
	}
}

// TestListenersInherited runs itself as a child holding a TCP listener at fd 3, the way systemd starts a socket-activated unit
func TestListenersInherited(t *testing.T) {
	if os.Getenv("SD_TEST_CHILD") == "1" {
		lns, err := Listeners()
		if err != nil || len(lns) != 1 || lns[0].Name != "web" || os.Getenv("LISTEN_FDS") != "" {
			os.Stdout.WriteString("bad\n")
			os.Exit(1)
		}
		c, err := lns[0].Accept()
		if err != nil {
			os.Exit(1)
		}
		c.Write([]byte("hi"))
		c.Close()
		os.Exit(0)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	f, err := ln.(*net.TCPListener).File()
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	cmd := exec.Command("sh", "-c", `LISTEN_PID=$$ exec "$0" -test.run '^TestListenersInherited$'`, os.Args[0])
	cmd.Env = append(os.Environ(), "SD_TEST_CHILD=1", "LISTEN_FDS=1", "LISTEN_FDNAMES=web")
	cmd.ExtraFiles = []*os.File{f}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	c, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 2)
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	if _, err := c.Read(buf); err != nil || string(buf) != "hi" {
		t.Fatalf("read %q, %v", buf, err)
	}
	c.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatalf("child: %v", err)
	}
}
