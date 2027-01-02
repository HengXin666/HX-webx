// Package sd speaks the two systemd protocols the daemon needs, sd_notify and socket activation, without a dependency
package sd

import (
	"errors"
	"net"
	"os"
	"strconv"
	"time"
)

// Notify sends state to $NOTIFY_SOCKET; false with no error when the process was not started by a notify unit
func Notify(state string) (bool, error) {
	path := os.Getenv("NOTIFY_SOCKET")
	if path == "" {
		return false, nil
	}
	addr, err := notifyAddr(path)
	if err != nil {
		return false, err
	}
	conn, err := net.DialUnix("unixgram", nil, addr)
	if err != nil {
		return false, err
	}
	defer conn.Close()
	if _, err := conn.Write([]byte(state)); err != nil {
		return false, err
	}
	return true, nil
}

// notifyAddr reads a socket path; a leading @ is the abstract namespace
func notifyAddr(path string) (*net.UnixAddr, error) {
	switch {
	case path[0] == '@':
		return &net.UnixAddr{Name: "\x00" + path[1:], Net: "unixgram"}, nil
	case path[0] == '/':
		return &net.UnixAddr{Name: path, Net: "unixgram"}, nil
	}
	return nil, errors.New("NOTIFY_SOCKET is neither an absolute path nor abstract")
}

// WatchdogInterval is WatchdogSec as systemd passed it, when the watchdog is meant for this process
func WatchdogInterval() (time.Duration, bool) {
	return watchdog(os.Getenv, os.Getpid())
}

func watchdog(getenv func(string) string, pid int) (time.Duration, bool) {
	usec, err := strconv.ParseUint(getenv("WATCHDOG_USEC"), 10, 63)
	if err != nil || usec == 0 {
		return 0, false
	}
	if p := getenv("WATCHDOG_PID"); p != "" {
		if n, err := strconv.Atoi(p); err != nil || n != pid {
			return 0, false
		}
	}
	return time.Duration(usec) * time.Microsecond, true
}
