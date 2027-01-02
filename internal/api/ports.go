package api

import (
	"bytes"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// procInfo is a process listening on a port, in the Node ProcessInfo shape
type procInfo struct {
	PID       int      `json:"pid"`
	Command   string   `json:"command"`
	Args      []string `json:"args"`
	StartedAt any      `json:"startedAt"`
}

// listenInodes reads /proc/net/tcp{,6} for sockets in LISTEN on port, rather than spawning ss or lsof
func listenInodes(port int) map[string]bool {
	want := ":" + strings.ToUpper(strconv.FormatInt(int64(port), 16))
	for len(want) < 5 {
		want = ":0" + want[1:]
	}
	inodes := map[string]bool{}
	for _, file := range []string{"/proc/net/tcp", "/proc/net/tcp6"} {
		b, err := os.ReadFile(file)
		if err != nil {
			continue
		}
		for i, line := range strings.Split(string(b), "\n") {
			f := strings.Fields(line)
			if i == 0 || len(f) < 10 || f[3] != "0A" || !strings.HasSuffix(f[1], want) {
				continue
			}
			inodes[f[9]] = true
		}
	}
	return inodes
}

// listeners are the pids holding a listening socket on port; only processes this user may inspect are found
func listeners(port int) []int {
	inodes := listenInodes(port)
	if len(inodes) == 0 {
		return nil
	}
	var pids []int
	dirs, _ := os.ReadDir("/proc")
	for _, d := range dirs {
		pid, err := strconv.Atoi(d.Name())
		if err != nil {
			continue
		}
		fds, err := os.ReadDir(filepath.Join("/proc", d.Name(), "fd"))
		if err != nil {
			continue
		}
		for _, fd := range fds {
			link, err := os.Readlink(filepath.Join("/proc", d.Name(), "fd", fd.Name()))
			if err == nil && strings.HasPrefix(link, "socket:[") && inodes[link[8:len(link)-1]] {
				pids = append(pids, pid)
				break
			}
		}
	}
	sort.Ints(pids)
	return pids
}

// processesOn describes the listeners on port; argv is redacted on the way out like every /api field named args
func processesOn(port int) []procInfo {
	out := []procInfo{}
	for _, pid := range listeners(port) {
		p := procInfo{PID: pid, Args: []string{}}
		if b, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "cmdline")); err == nil {
			argv := strings.Split(string(bytes.TrimRight(b, "\x00")), "\x00")
			if len(argv) > 0 {
				p.Command, p.Args = filepath.Base(argv[0]), argv[1:]
			}
		}
		if p.Command == "" {
			if b, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "comm")); err == nil {
				p.Command = strings.TrimSpace(string(b))
			}
		}
		out = append(out, p)
	}
	return out
}
