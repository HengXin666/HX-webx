package service

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
)

const (
	timeoutMax  = 600_000
	envMaxKeys  = 64
	envMaxValue = 4096
	preStartMax = 4000
)

var envKeyRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)

// reservedEnv names are set by the launcher; a service env must not override them
var reservedEnv = map[string]bool{"HX_WEBX_SERVICE": true, "HX_WEBX_LAUNCHED_FROM": true}

// Deploy holds the optional deploy fields; a nil timeout means the built-in default
type Deploy struct {
	Env          map[string]string
	PreStart     string
	StopTimeout  *time.Duration
	ReadyTimeout *time.Duration
}

func parseDeploy(o rawjson.Object) (Deploy, error) {
	var d Deploy
	env, err := o.StringMap("env")
	if err != nil {
		return Deploy{}, err
	}
	if len(env) > envMaxKeys {
		return Deploy{}, fmt.Errorf("env has more than %d keys", envMaxKeys)
	}
	for k, v := range env {
		if !envKeyRE.MatchString(k) {
			return Deploy{}, errors.New("env has an invalid variable name")
		}
		if reservedEnv[k] {
			return Deploy{}, fmt.Errorf("env must not set %s", k)
		}
		if len(v) > envMaxValue {
			return Deploy{}, fmt.Errorf("env.%s is longer than %d characters", k, envMaxValue)
		}
	}
	if len(env) > 0 {
		d.Env = env
	}
	pre, err := o.String("preStart")
	if err != nil {
		return Deploy{}, err
	}
	d.PreStart = strings.TrimSpace(pre)
	if len(d.PreStart) > preStartMax {
		return Deploy{}, fmt.Errorf("preStart is longer than %d characters", preStartMax)
	}
	if d.StopTimeout, err = timeout(o, "stopTimeoutMs", 0); err != nil {
		return Deploy{}, err
	}
	if d.ReadyTimeout, err = timeout(o, "readyTimeoutMs", 500); err != nil {
		return Deploy{}, err
	}
	return d, nil
}

func timeout(o rawjson.Object, key string, min int64) (*time.Duration, error) {
	n, ok, err := o.Int(key)
	if err != nil || (ok && (n < min || n > timeoutMax)) {
		return nil, fmt.Errorf("%s must be an integer %d-%d", key, min, timeoutMax)
	}
	if !ok {
		return nil, nil
	}
	d := time.Duration(n) * time.Millisecond
	return &d, nil
}
