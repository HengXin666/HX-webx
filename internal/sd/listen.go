package sd

import (
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
)

// listenFDsStart is SD_LISTEN_FDS_START, the first inherited descriptor
const listenFDsStart = 3

// Listener is one socket systemd handed over, with its FileDescriptorName
type Listener struct {
	Name string
	net.Listener
}

// Listeners takes the sockets passed by socket activation and clears the variables so children do not see them.
// Nothing passed is no error; a descriptor that is not a listening stream socket is
func Listeners() ([]Listener, error) {
	n, names := listenFDs(os.Getenv, os.Getpid())
	for _, k := range []string{"LISTEN_PID", "LISTEN_FDS", "LISTEN_FDNAMES"} {
		_ = os.Unsetenv(k)
	}
	var out []Listener
	for i := 0; i < n; i++ {
		fd := listenFDsStart + i
		syscall.CloseOnExec(fd)
		f := os.NewFile(uintptr(fd), names[i])
		ln, err := net.FileListener(f)
		// FileListener dups the descriptor; the original is ours to close
		f.Close()
		if err != nil {
			for _, l := range out {
				l.Close()
			}
			return nil, fmt.Errorf("inherited fd %d (%s): %w", fd, names[i], err)
		}
		out = append(out, Listener{Name: names[i], Listener: ln})
	}
	return out, nil
}

// listenFDs is how many descriptors were passed to pid and their names, one per descriptor
func listenFDs(getenv func(string) string, pid int) (int, []string) {
	p, err := strconv.Atoi(getenv("LISTEN_PID"))
	if err != nil || p != pid {
		return 0, nil
	}
	n, err := strconv.Atoi(getenv("LISTEN_FDS"))
	if err != nil || n <= 0 {
		return 0, nil
	}
	names := make([]string, n)
	if raw := getenv("LISTEN_FDNAMES"); raw != "" {
		for i, s := range strings.SplitN(raw, ":", n) {
			names[i] = s
		}
	}
	for i := range names {
		if names[i] == "" {
			names[i] = "unknown"
		}
	}
	return n, names
}
