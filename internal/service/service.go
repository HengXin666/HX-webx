// Package service is one registered Web service: what the daemon runs and where it answers
package service

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
)

var nameRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)

// Name is a validated service name; it also names groups' members and the service's unit
type Name string

func ParseName(s string) (Name, error) {
	if !nameRE.MatchString(s) {
		return "", errors.New("name must be 1-64 letters, digits, dot, dash or underscore, starting with a letter or digit")
	}
	return Name(s), nil
}

// Source says who declared an entry
type Source string

const (
	SourceAI     Source = "ai"
	SourceManual Source = "manual"
	SourceCLI    Source = "cli"
)

// ParseSource maps absent to manual, as the Node store did
func ParseSource(s string) (Source, error) {
	switch Source(s) {
	case "":
		return SourceManual, nil
	case SourceAI, SourceManual, SourceCLI:
		return Source(s), nil
	}
	return "", errors.New("source must be ai, manual or cli")
}

type Protocol string

const (
	HTTP  Protocol = "http"
	HTTPS Protocol = "https"
)

// Service is one declared Web service. Pinned is the only switch that brings it up without a user action
type Service struct {
	Name         Name
	Host         string
	Port         uint16
	Protocol     Protocol
	Path         string
	HealthPath   string
	Description  string
	Workdir      string
	StartCommand string
	Icon         string
	EgressGroup  string
	Source       Source
	CreatedAt    time.Time
	UpdatedAt    time.Time
	// TTL of zero never expires
	TTL    time.Duration
	Pinned bool
	Deploy Deploy
	// Extra holds members this version does not know, kept for a later writer
	Extra json.RawMessage
}

// Legacy is what an old registry entry says about pinning besides pinned itself
type Legacy struct {
	// Critical is nil when the entry has no critical member
	Critical *bool
}

var knownKeys = []string{
	"name", "host", "port", "protocol", "path", "healthPath", "description", "workdir", "startCommand",
	"icon", "egressGroup", "source", "createdAt", "updatedAt", "ttlMs", "pinned", "critical",
	"env", "preStart", "stopTimeoutMs", "readyTimeoutMs",
}

// Parse reads one data/registry.json entry
func Parse(o rawjson.Object) (Service, Legacy, error) {
	var s Service
	var legacy Legacy
	fail := func(err error) (Service, Legacy, error) { return Service{}, Legacy{}, err }

	rawName, err := o.String("name")
	if err != nil {
		return fail(err)
	}
	if s.Name, err = ParseName(rawName); err != nil {
		return fail(err)
	}
	port, ok, err := o.Int("port")
	if err != nil {
		return fail(err)
	}
	if !ok || port < 1 || port > 65535 {
		return fail(errors.New("port must be 1-65535"))
	}
	s.Port = uint16(port)
	if s.Host, err = o.String("host"); err != nil {
		return fail(err)
	}
	if s.Host == "" {
		s.Host = "127.0.0.1"
	}
	proto, err := o.String("protocol")
	if err != nil {
		return fail(err)
	}
	switch Protocol(proto) {
	case "", HTTP:
		s.Protocol = HTTP
	case HTTPS:
		s.Protocol = HTTPS
	default:
		return fail(errors.New("protocol must be http or https"))
	}
	for key, dst := range map[string]*string{
		"path": &s.Path, "healthPath": &s.HealthPath, "description": &s.Description, "workdir": &s.Workdir,
		"startCommand": &s.StartCommand, "icon": &s.Icon, "egressGroup": &s.EgressGroup,
	} {
		if *dst, err = o.String(key); err != nil {
			return fail(err)
		}
	}
	src, err := o.String("source")
	if err != nil {
		return fail(err)
	}
	if s.Source, err = ParseSource(src); err != nil {
		return fail(err)
	}
	if s.CreatedAt, err = millis(o, "createdAt"); err != nil {
		return fail(err)
	}
	if s.UpdatedAt, err = millis(o, "updatedAt"); err != nil {
		return fail(err)
	}
	ttl, _, err := o.Int("ttlMs")
	if err != nil {
		return fail(err)
	}
	if ttl < 0 {
		return fail(errors.New("ttlMs must not be negative"))
	}
	s.TTL = time.Duration(ttl) * time.Millisecond
	if s.Pinned, err = o.Bool("pinned"); err != nil {
		return fail(err)
	}
	if o.Has("critical") {
		c, err := o.Bool("critical")
		if err != nil {
			return fail(err)
		}
		legacy.Critical = &c
	}
	if s.Deploy, err = parseDeploy(o); err != nil {
		return fail(err)
	}
	s.Extra = o.Extra(knownKeys...)
	return s, legacy, nil
}

func millis(o rawjson.Object, key string) (time.Time, error) {
	n, ok, err := o.Int(key)
	if err != nil {
		return time.Time{}, err
	}
	if !ok || n < 0 {
		return time.Time{}, fmt.Errorf("%s must be epoch milliseconds", key)
	}
	return time.UnixMilli(n), nil
}
