// Package alert routes alerts to the desktop and webhooks by the notify config: rules, quiet hours, dedupe and a per-minute limit
package alert

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/notify"
)

// Alert is one thing worth telling the owner; Tag groups repeats for dedupe
type Alert struct {
	Kind    string
	Level   notify.Level
	Service string
	Title   string
	Body    string
	Tag     string
}

var levelRank = map[notify.Level]int{notify.Info: 0, notify.Warn: 1, notify.Error: 2}

func kindMatches(pattern, kind string) bool {
	switch {
	case pattern == "*":
		return true
	case strings.HasSuffix(pattern, ".*"):
		return strings.HasPrefix(kind, strings.TrimSuffix(pattern, "*"))
	}
	return pattern == kind
}

// Route lists the enabled channel ids an alert goes to, in config order
func Route(c notify.Config, a Alert) []string {
	hit := map[string]bool{}
	for _, r := range c.Rules {
		if levelRank[a.Level] < levelRank[r.MinLevel] {
			continue
		}
		for _, k := range r.Kinds {
			if kindMatches(k, a.Kind) {
				for _, id := range r.Channels {
					hit[id] = true
				}
				break
			}
		}
	}
	var out []string
	for _, ch := range c.Channels {
		if hit[ch.ChannelID()] && enabled(ch) {
			out = append(out, ch.ChannelID())
		}
	}
	return out
}

func enabled(ch notify.Channel) bool {
	switch v := ch.(type) {
	case notify.Desktop:
		return v.Enabled
	case notify.Webhook:
		return v.Enabled
	}
	return false
}

func minutes(hhmm string) int {
	return int(hhmm[0]-'0')*600 + int(hhmm[1]-'0')*60 + int(hhmm[3]-'0')*10 + int(hhmm[4]-'0')
}

// InQuiet reports whether at falls in the quiet hours, read in their own zone; a window may wrap midnight
func InQuiet(q notify.QuietHours, at time.Time) bool {
	if !q.Enabled || len(q.Start) != 5 || len(q.End) != 5 {
		return false
	}
	start, end := minutes(q.Start), minutes(q.End)
	if start == end {
		return false
	}
	loc, err := time.LoadLocation(q.Timezone)
	if err != nil {
		loc = time.UTC
	}
	t := at.In(loc)
	now := t.Hour()*60 + t.Minute()
	if start < end {
		return now >= start && now < end
	}
	return now >= start || now < end
}

// DefaultTimezone is TZ, else the zone /etc/localtime links to, else UTC
func DefaultTimezone() string {
	if tz := strings.TrimPrefix(strings.TrimSpace(os.Getenv("TZ")), ":"); tz != "" {
		if _, err := time.LoadLocation(tz); err == nil {
			return tz
		}
	}
	if target, err := filepath.EvalSymlinks("/etc/localtime"); err == nil {
		if i := strings.Index(target, "zoneinfo/"); i >= 0 {
			if zone := target[i+len("zoneinfo/"):]; zone != "" {
				if _, err := time.LoadLocation(zone); err == nil {
					return zone
				}
			}
		}
	}
	return "UTC"
}

// DefaultConfig is the behavior before routing existed: everything to the desktop
func DefaultConfig(now time.Time) notify.Config {
	return notify.Config{
		Channels:   []notify.Channel{notify.Desktop{Name: "桌面通知", Enabled: true}},
		Rules:      []notify.Rule{{Kinds: []string{"*"}, MinLevel: notify.Info, Channels: []string{"desktop"}}},
		Quiet:      notify.QuietHours{Start: "23:00", End: "07:00", Timezone: DefaultTimezone()},
		LastReadAt: now,
	}
}

var placeholder = regexp.MustCompile(`\{\{(\w+)\}\}`)

func templateValues(a Alert, at time.Time) map[string]string {
	host := os.Getenv("HX_WEBX_HOST_LABEL")
	if host == "" {
		host = "hx-webx"
	}
	return map[string]string{
		"title": a.Title, "body": a.Body, "level": string(a.Level), "kind": a.Kind, "service": a.Service,
		"at": at.UTC().Format("2006-01-02T15:04:05.000Z"), "host": host,
	}
}

// renderBody fills a JSON body template, each value JSON-string escaped; no template sends a fixed JSON shape
func renderBody(tmpl string, v map[string]string) string {
	if strings.TrimSpace(tmpl) == "" {
		b, _ := json.Marshal(map[string]string{"title": v["title"], "body": v["body"], "level": v["level"], "kind": v["kind"], "service": v["service"], "at": v["at"]})
		return string(b)
	}
	return placeholder.ReplaceAllStringFunc(tmpl, func(m string) string {
		val, ok := v[m[2:len(m)-2]]
		if !ok {
			return m
		}
		b, _ := json.Marshal(val)
		return string(b[1 : len(b)-1])
	})
}

func renderURL(u string, v map[string]string) string {
	return placeholder.ReplaceAllStringFunc(u, func(m string) string {
		val, ok := v[m[2:len(m)-2]]
		if !ok {
			return m
		}
		return strings.ReplaceAll(url.QueryEscape(val), "+", "%20")
	})
}

// MaskURL keeps scheme and host; a path or query, where webhook secrets live, becomes ***
func MaskURL(raw string) string {
	u, err := url.Parse(placeholder.ReplaceAllString(raw, "x"))
	if err != nil || u.Host == "" {
		return Mask
	}
	if (u.Path == "" || u.Path == "/") && u.RawQuery == "" {
		return u.Scheme + "://" + u.Host + "/"
	}
	return u.Scheme + "://" + u.Host + "/" + Mask
}

// Mask stands for a stored secret in reads, and means "keep it" in writes
const Mask = "***"
