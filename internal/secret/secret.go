// Package secret holds downstream credentials and the panel's own login; nothing here is ever printed
package secret

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	"github.com/HengXin666/HX-webx/internal/rawjson"
)

// Credential is Bearer, Basic, Header or FormLogin
type Credential interface{ Type() string }

type Bearer struct {
	Token string `json:"token"`
	Note  string `json:"note,omitempty"`
}

type Basic struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Note     string `json:"note,omitempty"`
}

// Header with SessionOnly is injected only for password-login sessions
type Header struct {
	Name        string `json:"name"`
	Value       string `json:"value"`
	SessionOnly bool   `json:"sessionOnly,omitempty"`
	Note        string `json:"note,omitempty"`
}

// FormLogin trades username and password for a session cookie
type FormLogin struct {
	LoginPath   string `json:"loginPath"`
	Method      string `json:"method,omitempty"`
	ContentType string `json:"contentType,omitempty"`
	Body        string `json:"body,omitempty"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	CookieName  string `json:"cookieName,omitempty"`
	Note        string `json:"note,omitempty"`
}

func (Bearer) Type() string    { return "bearer" }
func (Basic) Type() string     { return "basic" }
func (Header) Type() string    { return "header" }
func (FormLogin) Type() string { return "form-login" }

// ParseCredential reads one credentials.json value; errors never carry a value
func ParseCredential(raw json.RawMessage) (Credential, error) {
	o, err := rawjson.ParseObject(raw)
	if err != nil {
		return nil, err
	}
	typ, err := o.String("type")
	if err != nil {
		return nil, err
	}
	var c Credential
	var missing bool
	switch typ {
	case "bearer":
		var v Bearer
		err = json.Unmarshal(raw, &v)
		missing, c = v.Token == "", v
	case "basic":
		var v Basic
		err = json.Unmarshal(raw, &v)
		missing, c = v.Username == "" || v.Password == "", v
	case "header":
		var v Header
		err = json.Unmarshal(raw, &v)
		missing, c = v.Name == "" || v.Value == "", v
	case "form-login":
		var v FormLogin
		err = json.Unmarshal(raw, &v)
		missing, c = v.LoginPath == "" || v.Username == "" || v.Password == "", v
		if v.Method != "" && v.Method != "POST" && v.Method != "GET" {
			return nil, errors.New("method must be POST or GET")
		}
	default:
		return nil, errors.New("type must be bearer, basic, header or form-login")
	}
	if err != nil {
		return nil, errors.New("fields have the wrong types for " + typ)
	}
	if missing {
		return nil, errors.New("required fields are empty for " + typ)
	}
	return c, nil
}

// MarshalCredential writes the credentials.json shape, type included
func MarshalCredential(c Credential) ([]byte, error) {
	body, err := json.Marshal(c)
	if err != nil {
		return nil, err
	}
	o, err := rawjson.ParseObject(body)
	if err != nil {
		return nil, err
	}
	o["type"], _ = json.Marshal(c.Type())
	return json.Marshal(o)
}

// Auth is the panel login: a scrypt hash, the session signing key and the scripts' bearer token
type Auth struct {
	Username   string
	Salt       []byte
	Hash       []byte
	Secret     []byte
	AgentToken string
	CreatedAt  time.Time
	UpdatedAt  time.Time
}

// ParseAuth reads data/auth.json
func ParseAuth(o rawjson.Object) (Auth, error) {
	var a Auth
	if v, _, err := o.Int("version"); err != nil || v != 1 {
		return Auth{}, errors.New("version must be 1")
	}
	var err error
	if a.Username, err = o.String("username"); err != nil || a.Username == "" {
		return Auth{}, errors.New("username is required")
	}
	if a.AgentToken, err = o.String("agentToken"); err != nil || a.AgentToken == "" {
		return Auth{}, errors.New("agentToken is required")
	}
	for key, dst := range map[string]*[]byte{"salt": &a.Salt, "hash": &a.Hash, "secret": &a.Secret} {
		s, err := o.String(key)
		if err != nil || s == "" {
			return Auth{}, errors.New(key + " is required")
		}
		if *dst, err = hex.DecodeString(s); err != nil {
			return Auth{}, errors.New(key + " must be hex")
		}
	}
	created, _, _ := o.Int("createdAt")
	updated, _, _ := o.Int("updatedAt")
	a.CreatedAt, a.UpdatedAt = time.UnixMilli(created), time.UnixMilli(updated)
	return a, nil
}
