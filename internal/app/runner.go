package app

import (
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"strings"

	"github.com/HengXin666/HX-webx/internal/rawjson"
)

var (
	unitRE   = regexp.MustCompile(`^[A-Za-z0-9:_.@\\-]+\.(service|scope)$`)
	envKeyRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// Runner is how an app's process is owned: Transient or Unit
type Runner interface{ runner() }

type RestartPolicy string

const (
	RestartNo        RestartPolicy = "no"
	RestartOnFailure RestartPolicy = "on-failure"
	RestartAlways    RestartPolicy = "always"
)

// Transient is a unit the daemon creates with systemd-run; Exec[0] is an absolute path
type Transient struct {
	Exec       []string          `json:"exec"`
	Workdir    string            `json:"workdir,omitempty"`
	Env        map[string]string `json:"env,omitempty"`
	Restart    RestartPolicy     `json:"restart"`
	RestartSec int               `json:"restartSec"`
}

// Unit is an installed user unit the daemon starts, stops and observes but never edits
type Unit struct {
	Unit string `json:"unit"`
}

func (Transient) runner() {}
func (Unit) runner()      {}

// ParseRunner reads a runner object; kind picks the restart default, since a closed desktop app exits 0
func ParseRunner(o rawjson.Object, kind Kind) (Runner, error) {
	typ, err := o.String("type")
	if err != nil {
		return nil, err
	}
	switch typ {
	case "unit":
		u, err := o.String("unit")
		if err != nil || !unitRE.MatchString(strings.TrimSpace(u)) {
			return nil, errors.New("runner.unit must be a .service or .scope unit name")
		}
		return Unit{Unit: strings.TrimSpace(u)}, nil
	case "transient":
	default:
		return nil, errors.New("runner.type must be transient or unit")
	}
	var t Transient
	items, err := o.Array("exec")
	if err != nil {
		return nil, errors.New("runner.exec must be an array")
	}
	for _, raw := range items {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			t.Exec = append(t.Exec, s)
		}
	}
	if len(t.Exec) == 0 || !strings.HasPrefix(t.Exec[0], "/") {
		return nil, errors.New("runner.exec[0] must be an absolute path")
	}
	wd, err := o.String("workdir")
	if err != nil {
		return nil, errors.New("runner.workdir must be a string")
	}
	t.Workdir = strings.TrimSpace(wd)
	if t.Workdir != "" && !strings.HasPrefix(t.Workdir, "/") {
		return nil, errors.New("runner.workdir must be an absolute path")
	}
	if env, err := o.Object("env"); err != nil {
		return nil, errors.New("runner.env must be an object")
	} else if env != nil {
		for _, k := range env.Keys() {
			v, err := env.String(k)
			if err != nil || !envKeyRE.MatchString(k) {
				return nil, errors.New("runner.env has an invalid variable")
			}
			if t.Env == nil {
				t.Env = map[string]string{}
			}
			t.Env[k] = v
		}
	}
	restart, _ := o.String("restart")
	switch RestartPolicy(restart) {
	case RestartNo, RestartOnFailure, RestartAlways:
		t.Restart = RestartPolicy(restart)
	default:
		t.Restart = RestartOnFailure
		if kind == KindDesktop {
			t.Restart = RestartNo
		}
	}
	t.RestartSec = 2
	if o.Has("restartSec") {
		var f float64
		if json.Unmarshal(o["restartSec"], &f) == nil {
			t.RestartSec = int(math.Min(600, math.Max(1, math.Round(f))))
		}
	}
	return t, nil
}

// MarshalRunner writes the same tagged shape apps.json used
func MarshalRunner(r Runner) ([]byte, error) {
	switch v := r.(type) {
	case Transient:
		return json.Marshal(struct {
			Type string `json:"type"`
			Transient
		}{"transient", v})
	case Unit:
		return json.Marshal(struct {
			Type string `json:"type"`
			Unit
		}{"unit", v})
	}
	return nil, errors.New("unknown runner")
}

// UnmarshalRunner reads what MarshalRunner wrote
func UnmarshalRunner(b []byte, kind Kind) (Runner, error) {
	o, err := rawjson.ParseObject(b)
	if err != nil {
		return nil, err
	}
	return ParseRunner(o, kind)
}
