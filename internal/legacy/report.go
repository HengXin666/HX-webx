// Package legacy reads the Node panel's data dir into a store batch; it never writes the old files
package legacy

import (
	"fmt"
	"io"
	"strings"

	"github.com/HengXin666/HX-webx/internal/store"
)

// Outcome is what one old file contributed. Reasons name entries and fields, never values, since entries carry secrets
type Outcome struct {
	File     string
	Imported int
	Skipped  int
	Rejected int
	// FileError rejects the whole file: nothing from it is imported
	FileError string
	Note      string
	Reasons   []string
}

func (o *Outcome) reject(format string, args ...any) {
	o.Rejected++
	o.Reasons = append(o.Reasons, fmt.Sprintf(format, args...))
}

// Report is everything Read found plus the batch to write
type Report struct {
	Outcomes []*Outcome
	Batch    store.Batch
	// Unread lists top-level names Read did not recognize
	Unread []string
}

// Failed is true when any file or entry was rejected
func (r Report) Failed() bool {
	for _, o := range r.Outcomes {
		if o.FileError != "" || o.Rejected > 0 {
			return true
		}
	}
	return false
}

// Print writes one line per file, then one indented line per rejection
func (r Report) Print(w io.Writer) {
	width := 0
	for _, o := range r.Outcomes {
		width = max(width, len(o.File))
	}
	for _, o := range r.Outcomes {
		line := fmt.Sprintf("%-*s  ", width, o.File)
		switch {
		case o.FileError != "":
			line += "rejected: " + o.FileError
		case o.Imported+o.Skipped+o.Rejected == 0 && o.Note != "":
			fmt.Fprintln(w, line+o.Note)
			continue
		default:
			line += fmt.Sprintf("imported %d  skipped %d  rejected %d", o.Imported, o.Skipped, o.Rejected)
		}
		if o.Note != "" {
			line += "  (" + o.Note + ")"
		}
		fmt.Fprintln(w, line)
		for _, reason := range o.Reasons {
			fmt.Fprintln(w, "    "+reason)
		}
	}
	if len(r.Unread) > 0 {
		fmt.Fprintf(w, "not read: %s\n", strings.Join(r.Unread, ", "))
	}
}
