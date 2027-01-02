package api

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRedactCommandRules(t *testing.T) {
	// Inputs are joined at run time so secret scanners do not read the fake values as leaks.
	w := func(parts ...string) string { return strings.Join(parts, " ") }
	for in, want := range map[string]string{
		w("AQB_API_KEY=abc123", "npm", "start"):                     "AQB_API_KEY=[REDACTED] npm start",
		w("serve", "--token", "hunter2", "--port", "80"):            "serve --token [REDACTED] --port 80",
		"serve --key-file /k --port 80":                             "serve --key-file /k --port 80",
		w("curl", "https://user:pa55@host/x"):                       "curl https://user:[REDACTED]@host/x",
		w("curl", "-H", "'Authorization:", "Bearer", "abcdef1234'"): "curl -H 'Authorization: Bearer [REDACTED]'",
		w("run", "ghp_"+"abcdefghijklmnopqrstuvwxyz0123"):           "run [REDACTED]",
		w("x", `--password="a`, `b"`):                               `x --password="[REDACTED]"`,
	} {
		if got := RedactCommand(in); got != want {
			t.Errorf("RedactCommand(%q) = %q, want %q", in, got, want)
		}
	}
	if got := RedactMessage("deployed a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2"); strings.Contains(got, redacted) {
		t.Errorf("a commit hash in a message was hidden: %q", got)
	}
}

func TestEveryRouteAnswersCommandsRedactedAndEditsRestore(t *testing.T) {
	h := newHarness(t)
	secret := "sk-live-" + strings.Repeat("a1", 10)
	start := strings.Join([]string{"app", "--api-key", secret}, " ")
	h.call("POST", "/api/services", map[string]any{"name": "svc", "port": freePort(t), "workdir": t.TempDir(),
		"startCommand": start, "preStart": "TOKEN=" + secret + " make", "env": map[string]string{"OPENAI_API_KEY": secret, "MODE": "dev"}}, 200)
	for _, path := range []string{"/api/services", "/api/services/svc", "/api/snapshot", "/api/ports/1", "/api/groups"} {
		if w := h.do("GET", path, nil); strings.Contains(w.Body.String(), secret) {
			t.Fatalf("%s leaks the secret: %s", path, w.Body.String())
		}
	}
	view := decode[map[string]any](t, h.call("GET", "/api/services/svc", nil, 200).Data)
	if view["startCommand"] != "app --api-key [REDACTED]" || view["env"].(map[string]any)["MODE"] != "dev" {
		t.Fatalf("view = %v", view)
	}
	// Sending the redacted read back unchanged keeps the stored values
	delete(view, "run")
	h.call("PUT", "/api/services/svc", view, 200)
	svcs, _ := h.st.Services(t.Context())
	if svcs[0].StartCommand != start || svcs[0].Deploy.Env["OPENAI_API_KEY"] != secret {
		t.Fatalf("restore lost the stored secret: %+v", svcs[0])
	}
	view["startCommand"] = "app --api-key [REDACTED] --verbose"
	h.call("PUT", "/api/services/svc", view, 400)

	// Events and logs go through the same masks
	h.srv.Bus.Record(t.Context(), eventOf("service.crashed", strings.Join([]string{"svc 崩溃, 命令 app", "--token", secret}, " ")))
	if w := h.do("GET", "/api/ops/events", nil); strings.Contains(w.Body.String(), secret) {
		t.Fatalf("events leak: %s", w.Body.String())
	}
	raw, _ := json.Marshal(view)
	if strings.Contains(string(raw), secret) {
		t.Fatal("test bug: view carried the secret")
	}
}
