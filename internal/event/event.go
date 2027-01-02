// Package event is one orchestration event: what the daemon did and when, stamped by the daemon
package event

import (
	"encoding/json"
	"errors"
	"regexp"
	"time"

	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/rawjson"
)

var typeRE = regexp.MustCompile(`^[a-z_]+(\.[a-z_]+)+$`)

// Event is one line of data/ops/events-YYYY-MM-DD.jsonl; Detail values are scalars
type Event struct {
	At      time.Time
	Level   notify.Level
	Type    string
	Service string
	Group   string
	Message string
	Detail  json.RawMessage
}

// Parse reads one JSONL line; the Node process-local id is dropped
func Parse(line []byte) (Event, error) {
	o, err := rawjson.ParseObject(line)
	if err != nil {
		return Event{}, err
	}
	var e Event
	at, ok, err := o.Int("at")
	if err != nil || !ok || at <= 0 {
		return Event{}, errors.New("at must be epoch milliseconds")
	}
	e.At = time.UnixMilli(at)
	lvl, err := o.String("level")
	if err != nil {
		return Event{}, err
	}
	if e.Level, err = notify.ParseLevel(lvl); err != nil {
		return Event{}, err
	}
	if e.Type, err = o.String("type"); err != nil || !typeRE.MatchString(e.Type) {
		return Event{}, errors.New("type must look like area.action")
	}
	for key, dst := range map[string]*string{"service": &e.Service, "group": &e.Group, "message": &e.Message} {
		if *dst, err = o.String(key); err != nil {
			return Event{}, err
		}
	}
	detail, err := o.Object("detail")
	if err != nil {
		return Event{}, err
	}
	for _, k := range detail.Keys() {
		var v any
		_ = json.Unmarshal(detail[k], &v)
		switch v.(type) {
		case string, float64, bool, nil:
		default:
			return Event{}, errors.New("detail values must be scalars")
		}
	}
	if detail != nil {
		e.Detail, _ = json.Marshal(detail)
	}
	return e, nil
}
