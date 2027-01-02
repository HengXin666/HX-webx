package legacy

import (
	"bufio"
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"

	"github.com/HengXin666/HX-webx/internal/event"
	"github.com/HengXin666/HX-webx/internal/store"
)

var dayFileRE = regexp.MustCompile(`^events-\d{4}-\d{2}-\d{2}\.jsonl$`)

// readEvents reads every day file under ops/. A torn or bad line is rejected alone, as Node skipped it;
// the origin file:line makes a re-import of a file that grew since add only the new lines
func readEvents(dir string, add func(*Outcome) *Outcome) []store.OriginEvent {
	opsDir := filepath.Join(dir, "ops")
	entries, err := os.ReadDir(opsDir)
	if err != nil {
		return nil
	}
	var names []string
	for _, e := range entries {
		if dayFileRE.MatchString(e.Name()) {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return nil
	}
	sort.Strings(names)
	out := add(&Outcome{File: "ops/events-*.jsonl", Note: fmt.Sprintf("%d day files", len(names))})
	var events []store.OriginEvent
	for _, name := range names {
		f, err := os.Open(filepath.Join(opsDir, name))
		if err != nil {
			out.reject("%s: cannot read file", name)
			continue
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
		for line := 1; sc.Scan(); line++ {
			text := bytes.TrimSpace(sc.Bytes())
			if len(text) == 0 {
				continue
			}
			e, err := event.Parse(text)
			if err != nil {
				out.reject("%s:%d: %v", name, line, err)
				continue
			}
			events = append(events, store.OriginEvent{Origin: fmt.Sprintf("%s:%d", name, line), Event: e})
		}
		if err := sc.Err(); err != nil {
			out.reject("%s: %v", name, err)
		}
		_ = f.Close()
	}
	out.Imported = len(events)
	return events
}
