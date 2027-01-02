package hxapp

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/HengXin666/HX-webx/internal/app"
)

const miteMite = `{
  "hxapp": 1,
  "id": "hx-mitemite",
  "name": "HX-MiteMite",
  "icon": "hx-mitemite",
  "desktopId": "hx-mitemite",
  "launch": {"appimage": {"name": "HX-MiteMite"}},
  "singleInstance": true,
  "update": {
    "github": {"repo": "HengXin666/HX-MiteMite", "asset": "HX-MiteMite-*-x86_64.AppImage", "sums": "SHA256SUMS"},
    "script": {"asset": "update.sh", "rollback": ["rollback"]}
  },
  "health": {"process": "hx-mitemite"}
}`

const tokei = `{
  "hxapp": 1,
  "id": "hx-tokeid",
  "name": "HX Tokei daemon",
  "kind": "service",
  "launch": {"unit": "hx-tokeid.service"},
  "update": {"github": {"repo": "HengXin666/HX-Tokei"}, "script": {"path": "~/Apps/HX-Tokei/install-appimage.sh"}},
  "health": {"dbus": "org.hx.Tokei1"}
}`

func TestParseRealShapes(t *testing.T) {
	m, err := Parse([]byte(miteMite))
	if err != nil {
		t.Fatal(err)
	}
	if m.ID != "hx-mitemite" || m.Kind != app.KindDesktop || !m.SingleInstance {
		t.Fatalf("parsed %+v", m)
	}
	if img, ok := m.Launch.(AppImage); !ok || img.Link("/h/Apps") != "/h/Apps/HX-MiteMite.AppImage" {
		t.Fatalf("launch %+v", m.Launch)
	}
	if m.Update.Script.Asset != "update.sh" || m.Update.GitHub.Sums != "SHA256SUMS" {
		t.Fatalf("update %+v", m.Update)
	}
	a := m.App("/h/Apps", time.UnixMilli(1))
	if tr, ok := a.Runner.(app.Transient); !ok || tr.Exec[0] != "/h/Apps/HX-MiteMite.AppImage" || tr.Restart != app.RestartNo {
		t.Fatalf("runner %+v", a.Runner)
	}

	k, err := Parse([]byte(tokei))
	if err != nil {
		t.Fatal(err)
	}
	if k.Kind != app.KindService || k.Health != (DBus{Name: "org.hx.Tokei1"}) || k.Launch != (InstalledUnit{Unit: "hx-tokeid.service"}) {
		t.Fatalf("parsed %+v", k)
	}
	if _, ok := k.App("/h/Apps", time.Now()).Runner.(app.Unit); !ok {
		t.Fatal("an installed unit registers as runner=unit")
	}
}

func TestMarshalRoundTrip(t *testing.T) {
	for _, src := range []string{miteMite, tokei} {
		m, err := Parse([]byte(src))
		if err != nil {
			t.Fatal(err)
		}
		b, err := Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		back, err := Parse(b)
		if err != nil {
			t.Fatalf("reparse %s: %v", b, err)
		}
		if !reflect.DeepEqual(m, back) {
			t.Fatalf("round trip changed\n%+v\n%+v", m, back)
		}
	}
}

func TestParseRejects(t *testing.T) {
	base := `"hxapp": 1, "id": "x"`
	cases := map[string]string{
		"future format":         `{"hxapp": 2, "id": "x", "launch": {"unit": "x.service"}}`,
		"no launch":             `{` + base + `}`,
		"two launches":          `{` + base + `, "launch": {"unit": "x.service", "command": ["/bin/x"]}}`,
		"relative command":      `{` + base + `, "launch": {"command": ["x"]}}`,
		"typo key":              `{` + base + `, "launch": {"unit": "x.service"}, "singleInstanse": true}`,
		"nested typo":           `{` + base + `, "launch": {"appimage": {"name": "X", "arg": []}}}`,
		"svc prefix id":         `{"hxapp": 1, "id": "svc-x", "launch": {"unit": "x.service"}}`,
		"download needs image":  `{` + base + `, "launch": {"unit": "x.service"}, "update": {"github": {"repo": "o/x", "asset": "*.AppImage"}}}`,
		"download needs asset":  `{` + base + `, "launch": {"appimage": {"name": "X"}}, "update": {"github": {"repo": "o/x"}}}`,
		"script asset no sums":  `{` + base + `, "launch": {"appimage": {"name": "X"}}, "update": {"github": {"repo": "o/x"}, "script": {"asset": "update.sh"}}}`,
		"script path relative":  `{` + base + `, "launch": {"appimage": {"name": "X"}}, "update": {"script": {"path": "update.sh"}}}`,
		"script path and asset": `{` + base + `, "launch": {"appimage": {"name": "X"}}, "update": {"github": {"repo": "o/x", "sums": "S"}, "script": {"path": "/u", "asset": "u"}}}`,
		"bad repo":              `{` + base + `, "launch": {"appimage": {"name": "X"}}, "update": {"github": {"repo": "x", "asset": "*"}}}`,
		"two health":            `{` + base + `, "launch": {"unit": "x.service"}, "health": {"port": 1, "process": "x"}}`,
		"bad port":              `{` + base + `, "launch": {"unit": "x.service"}, "health": {"port": 70000}}`,
		"bad bus":               `{` + base + `, "launch": {"unit": "x.service"}, "health": {"dbus": "nodots"}}`,
		"image name path":       `{` + base + `, "launch": {"appimage": {"name": "../X"}}}`,
	}
	for name, src := range cases {
		if _, err := Parse([]byte(src)); err == nil {
			t.Errorf("%s: accepted %s", name, src)
		} else if strings.Contains(err.Error(), "{") {
			t.Errorf("%s: error echoes input: %v", name, err)
		}
	}
}
