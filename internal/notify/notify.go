// Package notify is the alert routing config: channels, rules and quiet hours (data/notify.json)
package notify

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
)

type Level string

const (
	Info  Level = "info"
	Warn  Level = "warn"
	Error Level = "error"
)

func ParseLevel(s string) (Level, error) {
	switch Level(s) {
	case Info, Warn, Error:
		return Level(s), nil
	}
	return "", errors.New("level must be info, warn or error")
}

// Channel is Desktop or Webhook; a webhook's URL and headers are secrets
type Channel interface{ ChannelID() string }

type Desktop struct {
	Name    string
	Enabled bool
}

type Webhook struct {
	ID      string
	Name    string
	Enabled bool
	// URL may carry {{placeholders}}
	URL          string
	Method       string
	Headers      map[string]string
	BodyTemplate string
}

func (Desktop) ChannelID() string   { return "desktop" }
func (w Webhook) ChannelID() string { return w.ID }

// Rule routes alerts whose kind matches and whose level is at least MinLevel
type Rule struct {
	Kinds    []string `json:"kinds"`
	MinLevel Level    `json:"minLevel"`
	Channels []string `json:"channels"`
}

type QuietHours struct {
	Enabled bool   `json:"enabled"`
	Start   string `json:"start"`
	End     string `json:"end"`
	// Timezone is an IANA zone name
	Timezone    string `json:"timezone"`
	AllowErrors bool   `json:"allowErrors"`
}

// Config always has a desktop channel, and every rule names existing channels
type Config struct {
	Channels   []Channel
	Rules      []Rule
	Quiet      QuietHours
	LastReadAt time.Time
}

var (
	channelIDRE  = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
	headerNameRE = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
	kindRE       = regexp.MustCompile(`^(\*|[a-z_]+(\.[a-z_]+)*(\.\*)?)$`)
	hhmmRE       = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)
	placeholder  = regexp.MustCompile(`\{\{(\w+)\}\}`)
)

const (
	maxChannels = 16
	maxRules    = 32
)

// Parse reads data/notify.json; unlike the Node loader it refuses a bad file instead of falling back to defaults
func Parse(o rawjson.Object) (Config, error) {
	v, _, err := o.Int("version")
	if err != nil || v != 1 {
		return Config{}, errors.New("version must be 1")
	}
	var c Config
	chans, err := o.Array("channels")
	if err != nil {
		return Config{}, err
	}
	if len(chans) > maxChannels {
		return Config{}, fmt.Errorf("channels has more than %d entries", maxChannels)
	}
	seen := map[string]bool{}
	for i, raw := range chans {
		co, err := rawjson.ParseObject(raw)
		if err != nil {
			return Config{}, fmt.Errorf("channels[%d] must be an object", i)
		}
		ch, err := parseChannel(co)
		if err != nil {
			return Config{}, fmt.Errorf("channels[%d]: %w", i, err)
		}
		if seen[ch.ChannelID()] {
			return Config{}, fmt.Errorf("channels[%d]: duplicate id", i)
		}
		seen[ch.ChannelID()] = true
		c.Channels = append(c.Channels, ch)
	}
	if !seen["desktop"] {
		c.Channels = append([]Channel{Desktop{Name: "桌面通知"}}, c.Channels...)
		seen["desktop"] = true
	}
	rules, err := o.Array("rules")
	if err != nil {
		return Config{}, err
	}
	if len(rules) > maxRules {
		return Config{}, fmt.Errorf("rules has more than %d entries", maxRules)
	}
	for i, raw := range rules {
		var r Rule
		if err := json.Unmarshal(raw, &r); err != nil {
			return Config{}, fmt.Errorf("rules[%d] is malformed", i)
		}
		if err := r.check(seen); err != nil {
			return Config{}, fmt.Errorf("rules[%d]: %w", i, err)
		}
		c.Rules = append(c.Rules, r)
	}
	q, err := o.Object("quietHours")
	if err != nil || q == nil {
		return Config{}, errors.New("quietHours must be an object")
	}
	if err := json.Unmarshal(mustJSON(q), &c.Quiet); err != nil {
		return Config{}, errors.New("quietHours is malformed")
	}
	if !hhmmRE.MatchString(c.Quiet.Start) || !hhmmRE.MatchString(c.Quiet.End) {
		return Config{}, errors.New("quietHours.start and end must be HH:MM")
	}
	if _, err := time.LoadLocation(c.Quiet.Timezone); err != nil || c.Quiet.Timezone == "" {
		return Config{}, errors.New("quietHours.timezone is not an IANA zone")
	}
	if center, err := o.Object("center"); err == nil && center != nil {
		if n, ok, err := center.Int("lastReadAt"); err == nil && ok {
			c.LastReadAt = time.UnixMilli(n)
		}
	}
	return c, nil
}

func (r *Rule) check(channels map[string]bool) error {
	if len(r.Kinds) == 0 {
		r.Kinds = []string{"*"}
	}
	for _, k := range r.Kinds {
		if !kindRE.MatchString(k) {
			return errors.New("kinds must be '*', 'service.*' or an exact kind")
		}
	}
	if r.MinLevel == "" {
		r.MinLevel = Info
	}
	if _, err := ParseLevel(string(r.MinLevel)); err != nil {
		return err
	}
	if len(r.Channels) == 0 {
		return errors.New("channels must not be empty")
	}
	for _, id := range r.Channels {
		if !channels[id] {
			return errors.New("channels must name existing channels")
		}
	}
	return nil
}

func parseChannel(o rawjson.Object) (Channel, error) {
	id, err := o.String("id")
	if err != nil || !channelIDRE.MatchString(id) {
		return nil, errors.New("id is invalid")
	}
	typ, _ := o.String("type")
	name, err := o.String("name")
	if err != nil || len(name) > 64 {
		return nil, errors.New("name must be a string of at most 64 characters")
	}
	enabled := true
	if o.Has("enabled") {
		enabled, _ = o.Bool("enabled")
	}
	if id == "desktop" || typ == "desktop" {
		if id != "desktop" || typ != "desktop" {
			return nil, errors.New("desktop channel needs id and type desktop")
		}
		if name == "" {
			name = "桌面通知"
		}
		return Desktop{Name: name, Enabled: enabled}, nil
	}
	if typ != "webhook" {
		return nil, errors.New("type must be desktop or webhook")
	}
	w := Webhook{ID: id, Name: name, Enabled: enabled}
	if w.Name == "" {
		w.Name = id
	}
	if w.URL, err = o.String("url"); err != nil || w.URL == "" {
		return nil, errors.New("url is required")
	}
	u, err := url.Parse(placeholder.ReplaceAllString(w.URL, "x"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, errors.New("url must be an http(s) address")
	}
	if w.Method, err = o.String("method"); err != nil {
		return nil, errors.New("method must be a string")
	}
	switch w.Method {
	case "":
		w.Method = "POST"
	case "POST", "PUT", "GET":
	default:
		return nil, errors.New("method must be POST, PUT or GET")
	}
	if w.Headers, err = o.StringMap("headers"); err != nil {
		return nil, errors.New("headers must be an object of strings")
	}
	for k := range w.Headers {
		if !headerNameRE.MatchString(k) {
			return nil, errors.New("headers has an invalid name")
		}
	}
	if w.Headers == nil {
		w.Headers = map[string]string{}
	}
	if w.BodyTemplate, err = o.String("bodyTemplate"); err != nil {
		return nil, errors.New("bodyTemplate must be a string")
	}
	if strings.TrimSpace(w.BodyTemplate) == "" {
		w.BodyTemplate = ""
	} else if !json.Valid([]byte(placeholder.ReplaceAllString(w.BodyTemplate, "x"))) {
		return nil, errors.New("bodyTemplate is not JSON once placeholders are filled")
	}
	return w, nil
}

func mustJSON(o rawjson.Object) []byte {
	b, _ := json.Marshal(o)
	return b
}
