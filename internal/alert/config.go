package alert

import (
	"encoding/json"
	"errors"
	"fmt"

	"github.com/HengXin666/HX-webx/internal/notify"
	"github.com/HengXin666/HX-webx/internal/rawjson"
)

// ApplyUpdate lays a PUT body over the stored config: omitted sections stay, a webhook without url or with a header value of ***
// keeps the stored one, and the result is validated by the same parser that reads the stored config
func ApplyUpdate(prev notify.Config, body map[string]any) (notify.Config, error) {
	b, err := json.Marshal(prev)
	if err != nil {
		return notify.Config{}, err
	}
	var next map[string]any
	if err := json.Unmarshal(b, &next); err != nil {
		return notify.Config{}, err
	}
	if raw, ok := body["channels"]; ok {
		chans, ok := raw.([]any)
		if !ok {
			return notify.Config{}, errors.New("channels 必须是数组")
		}
		ids := map[string]bool{}
		for i, item := range chans {
			c, ok := item.(map[string]any)
			if !ok {
				return notify.Config{}, fmt.Errorf("channels[%d] 必须是对象", i)
			}
			id, _ := c["id"].(string)
			ids[id] = true
			if err := keepWebhookSecrets(c, prev, id); err != nil {
				return notify.Config{}, err
			}
		}
		next["channels"] = chans
		if _, has := body["rules"]; !has {
			next["rules"] = keptRules(prev.Rules, ids)
		}
	}
	if raw, ok := body["rules"]; ok {
		next["rules"] = raw
	}
	if raw, ok := body["quietHours"]; ok {
		q, ok := raw.(map[string]any)
		if !ok {
			return notify.Config{}, errors.New("quietHours 必须是对象")
		}
		next["quietHours"] = map[string]any{
			"enabled": q["enabled"] == true, "allowErrors": q["allowErrors"] == true,
			"start": orDefault(q["start"], "23:00"), "end": orDefault(q["end"], "07:00"), "timezone": orDefault(q["timezone"], DefaultTimezone()),
		}
	}
	out, err := json.Marshal(next)
	if err != nil {
		return notify.Config{}, err
	}
	o, err := rawjson.ParseObject(out)
	if err != nil {
		return notify.Config{}, err
	}
	c, err := notify.Parse(o)
	if err != nil {
		return notify.Config{}, err
	}
	c.LastReadAt = prev.LastReadAt
	return c, nil
}

func orDefault(v any, def string) any {
	if v == nil {
		return def
	}
	return v
}

func keepWebhookSecrets(c map[string]any, prev notify.Config, id string) error {
	if c["type"] != "webhook" {
		return nil
	}
	var old *notify.Webhook
	for _, ch := range prev.Channels {
		if w, ok := ch.(notify.Webhook); ok && w.ID == id {
			old = &w
		}
	}
	if u, _ := c["url"].(string); u == "" && old != nil {
		c["url"] = old.URL
	}
	headers, ok := c["headers"].(map[string]any)
	if !ok {
		return nil
	}
	for k, v := range headers {
		if v != Mask {
			continue
		}
		if old == nil || old.Headers[k] == "" {
			return fmt.Errorf("%s.headers.%s 是掩码但没有已保存的值", id, k)
		}
		headers[k] = old.Headers[k]
	}
	return nil
}

func keptRules(rules []notify.Rule, ids map[string]bool) []notify.Rule {
	out := []notify.Rule{}
	for _, r := range rules {
		var chans []string
		for _, c := range r.Channels {
			if ids[c] || c == "desktop" {
				chans = append(chans, c)
			}
		}
		if len(chans) > 0 {
			r.Channels = chans
			out = append(out, r)
		}
	}
	return out
}

// MaskedChannels is the config's channels as reads show them: a webhook's url only as urlMasked, header values as ***
func MaskedChannels(c notify.Config) []map[string]any {
	out := make([]map[string]any, 0, len(c.Channels))
	for _, ch := range c.Channels {
		switch v := ch.(type) {
		case notify.Desktop:
			out = append(out, map[string]any{"id": "desktop", "type": "desktop", "name": v.Name, "enabled": v.Enabled})
		case notify.Webhook:
			headers := map[string]string{}
			for k := range v.Headers {
				headers[k] = Mask
			}
			m := map[string]any{"id": v.ID, "type": "webhook", "name": v.Name, "enabled": v.Enabled, "method": v.Method, "headers": headers, "urlMasked": MaskURL(v.URL)}
			if v.BodyTemplate != "" {
				m["bodyTemplate"] = v.BodyTemplate
			}
			out = append(out, m)
		}
	}
	return out
}
