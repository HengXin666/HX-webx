package notify

import "encoding/json"

// MarshalJSON writes the notify.json shape, so Parse reads it back
func (c Config) MarshalJSON() ([]byte, error) {
	type wire struct {
		Version    int              `json:"version"`
		Channels   []map[string]any `json:"channels"`
		Rules      []Rule           `json:"rules"`
		QuietHours QuietHours       `json:"quietHours"`
		Center     struct {
			LastReadAt int64 `json:"lastReadAt"`
		} `json:"center"`
	}
	w := wire{Version: 1, Rules: c.Rules, QuietHours: c.Quiet}
	if w.Rules == nil {
		w.Rules = []Rule{}
	}
	w.Center.LastReadAt = c.LastReadAt.UnixMilli()
	for _, ch := range c.Channels {
		switch v := ch.(type) {
		case Desktop:
			w.Channels = append(w.Channels, map[string]any{"id": "desktop", "type": "desktop", "name": v.Name, "enabled": v.Enabled})
		case Webhook:
			m := map[string]any{"id": v.ID, "type": "webhook", "name": v.Name, "enabled": v.Enabled, "url": v.URL, "method": v.Method, "headers": v.Headers}
			if v.BodyTemplate != "" {
				m["bodyTemplate"] = v.BodyTemplate
			}
			w.Channels = append(w.Channels, m)
		}
	}
	return json.Marshal(w)
}
