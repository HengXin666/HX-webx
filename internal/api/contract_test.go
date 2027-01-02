package api

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/HengXin666/HX-webx/internal/units"
)

// The requests and response shapes below are the ones docs/AI-INTEGRATION.md promises agents, in the order of its curl cheat sheet

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestAgentCheatSheetRoundTrip(t *testing.T) {
	h := newHarness(t)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "hello %s?%s", r.URL.Path, r.URL.RawQuery)
	}))
	defer backend.Close()
	port := backend.Listener.Addr().(*net.TCPAddr).Port

	// 1. port query before registering: the backend listens, nobody registered it
	pq := decode[map[string]any](t, h.call("GET", "/api/ports/"+strconv.Itoa(port), nil, 200).Data)
	if pq["used"] != true || len(pq["services"].([]any)) != 0 || len(pq["processes"].([]any)) == 0 {
		t.Fatalf("port query = %v", pq)
	}
	if proc := pq["processes"].([]any)[0].(map[string]any); proc["pid"] == nil || proc["command"] == "" {
		t.Fatalf("process = %v", proc)
	}
	free := decode[map[string]any](t, h.call("GET", "/api/ports/"+strconv.Itoa(freePort(t)), nil, 200).Data)
	if free["used"] != false {
		t.Fatalf("free port = %v", free)
	}
	h.call("GET", "/api/ports/70000", nil, 400)

	// 2. register
	reg := decode[map[string]any](t, h.call("POST", "/api/services", map[string]any{
		"name": "My-Blog", "port": port, "host": "127.0.0.1", "healthPath": "/healthz", "description": "AI 起的博客", "source": "ai",
	}, 200).Data)
	for k, want := range map[string]any{"name": "my-blog", "port": float64(port), "protocol": "http", "healthPath": "/healthz", "source": "ai", "ttlMs": float64(0)} {
		if reg[k] != want {
			t.Fatalf("register %s = %v, want %v (%v)", k, reg[k], want, reg)
		}
	}
	for _, k := range []string{"online", "failCount", "groups", "run", "createdAt", "updatedAt"} {
		if _, ok := reg[k]; !ok {
			t.Fatalf("register view lacks %s: %v", k, reg)
		}
	}
	h.call("POST", "/api/services", map[string]any{"name": "bad name", "port": 1}, 400)
	h.call("POST", "/api/services", map[string]any{"name": "x", "port": 0}, 400)

	// 3. list shows it online
	list := decode[[]map[string]any](t, h.call("GET", "/api/services", nil, 200).Data)
	if len(list) != 1 || list[0]["online"] != true || list[0]["run"].(map[string]any)["state"] != "unmanaged" {
		t.Fatalf("list = %v", list)
	}

	// 4. the proxy strips the name and keeps the rest of the path and the query
	w := h.do("GET", "/proxy/my-blog/a/b?x=1", nil)
	if w.Code != 200 || w.Body.String() != "hello /a/b?x=1" {
		t.Fatalf("proxy = %d %q", w.Code, w.Body.String())
	}
	if w := h.do("GET", "/proxy/my-blog", nil); w.Code != http.StatusFound || w.Header().Get("Location") != "/proxy/my-blog/" {
		t.Fatalf("bare proxy = %d %v", w.Code, w.Header())
	}
	if w := h.do("GET", "/proxy/nobody/", nil); w.Code != 404 {
		t.Fatalf("unknown proxy = %d", w.Code)
	}

	// 5-6. kill by port keeps the registration; the test's backend is our own process, so only the 404 path is exercised here
	gone := freePort(t)
	h.call("POST", "/api/services", map[string]any{"name": "ghost", "port": gone}, 200)
	h.call("POST", "/api/services/ghost/kill", map[string]any{"signal": "SIGKILL"}, 404)
	h.call("GET", "/api/services/ghost", nil, 200)

	// 2b. PUT edits an existing entry and 404s on a missing one; source is kept
	edited := decode[map[string]any](t, h.call("PUT", "/api/services/my-blog", map[string]any{"port": port, "description": "改过"}, 200).Data)
	if edited["description"] != "改过" || edited["source"] != "ai" || edited["healthPath"] != "/" {
		t.Fatalf("edit = %v", edited)
	}
	h.call("PUT", "/api/services/nobody", map[string]any{"port": 1}, 404)

	// 7. delete only unregisters
	del := decode[map[string]any](t, h.call("DELETE", "/api/services/ghost", nil, 200).Data)
	if del["removed"] != true || del["orphanRunning"] != false {
		t.Fatalf("delete = %v", del)
	}
	h.call("DELETE", "/api/services/ghost", nil, 404)

	// 9. logs of a service never started are empty, not an error
	logs := decode[map[string]any](t, h.call("GET", "/api/services/my-blog/logs?tail=100", nil, 200).Data)
	for _, k := range []string{"logFile", "exists", "size", "truncated", "content"} {
		if _, ok := logs[k]; !ok {
			t.Fatalf("logs lacks %s: %v", k, logs)
		}
	}

	// 10. stop refuses what the daemon did not start
	h.call("POST", "/api/services/my-blog/stop", map[string]any{"signal": "SIGTERM"}, 409)
	// 8. start refuses an entry without workdir and startCommand
	h.call("POST", "/api/services/my-blog/start", map[string]any{}, 400)
}

func TestManagedStartStopAndGroups(t *testing.T) {
	h := newHarness(t)
	dir := t.TempDir()
	for _, name := range []string{"jungle-api", "jungle-web"} {
		h.call("POST", "/api/services", map[string]any{"name": name, "port": freePort(t), "workdir": dir, "startCommand": "sleep 100", "readyTimeoutMs": 500}, 200)
	}
	started := decode[map[string]any](t, h.call("POST", "/api/services/jungle-api/start", map[string]any{}, 200).Data)
	if started["mode"] != unitMode || started["pid"].(float64) <= 0 || started["online"] != false || started["warning"] == nil {
		t.Fatalf("start = %v", started)
	}
	h.call("POST", "/api/services/jungle-api/start", map[string]any{}, 409)
	view := decode[map[string]any](t, h.call("GET", "/api/services/jungle-api", nil, 200).Data)
	run := view["run"].(map[string]any)
	if run["managed"] != true || run["unit"] != "hx-svc-jungle-api.service" || run["canStop"] != true {
		t.Fatalf("run = %v", run)
	}
	stopped := decode[map[string]any](t, h.call("POST", "/api/services/jungle-api/stop", map[string]any{}, 200).Data)
	if stopped["ok"] != true || len(stopped["killedPids"].([]any)) != 1 {
		t.Fatalf("stop = %v", stopped)
	}
	run = decode[map[string]any](t, h.call("GET", "/api/services/jungle-api", nil, 200).Data)["run"].(map[string]any)
	if run["state"] != "stopped" || run["respawn"].(map[string]any)["enabled"] != false {
		t.Fatalf("after stop run = %v", run)
	}

	bad := h.call("POST", "/api/groups", map[string]any{"name": "jungle", "members": []string{"jungle-api", "nope"}}, 400)
	if !strings.Contains(bad.Error, "nope") {
		t.Fatalf("unknown member error = %q", bad.Error)
	}
	h.call("POST", "/api/groups", map[string]any{"name": "Jungle", "title": "Jungle 控制台", "members": []string{"jungle-api", "jungle-web"}, "autostart": true}, 200)
	h.call("POST", "/api/services/jungle-web/start", map[string]any{}, 200)
	res := decode[map[string]any](t, h.call("POST", "/api/groups/jungle/start", map[string]any{}, 200).Data)
	items := res["items"].([]any)
	if res["ok"] != true || len(items) != 2 || items[0].(map[string]any)["action"] != "started" || items[1].(map[string]any)["action"] != "skipped" {
		t.Fatalf("group start = %v", res)
	}
	groups := decode[[]map[string]any](t, h.call("GET", "/api/groups", nil, 200).Data)
	if len(groups) != 1 || groups[0]["runningCount"] == nil || len(groups[0]["membersView"].([]any)) != 2 {
		t.Fatalf("groups = %v", groups)
	}
	res = decode[map[string]any](t, h.call("POST", "/api/groups/jungle/stop", map[string]any{}, 200).Data)
	items = res["items"].([]any)
	if items[0].(map[string]any)["name"] != "jungle-web" || items[0].(map[string]any)["action"] != "stopped" {
		t.Fatalf("group stop order = %v", res)
	}
	h.call("DELETE", "/api/services/jungle-web", nil, 200)
	g := decode[map[string]any](t, h.call("GET", "/api/groups/jungle", nil, 200).Data)
	if fmt.Sprint(g["members"]) != "[jungle-api]" {
		t.Fatalf("members after unregister = %v", g["members"])
	}
	h.call("DELETE", "/api/groups/jungle", nil, 200)
	h.call("POST", "/api/groups/jungle/start", nil, 404)
}

func TestRedeployBuildsBeforeStoppingAndKeepsOldOnFailure(t *testing.T) {
	h := newHarness(t)
	h.call("POST", "/api/services", map[string]any{"name": "demo", "port": freePort(t), "workdir": t.TempDir(), "startCommand": "sleep 100",
		"preStart": "make build", "readyTimeoutMs": 500}, 200)
	h.call("POST", "/api/services/demo/start", nil, 200)
	old := h.fake.Calls()
	h.fake.ResetCalls()
	_ = old
	h.fake.Jobs = func(j units.Job) units.JobResult {
		return units.JobResult{Code: 2, Output: "compile error\nTOKEN=abc123secretvalue"}
	}
	w := h.do("POST", "/api/services/demo/redeploy", map[string]any{"pull": true})
	var e envelope
	_ = json.Unmarshal(w.Body.Bytes(), &e)
	if w.Code != 502 || e.OK || !strings.Contains(e.Error, "pull") || strings.Contains(w.Body.String(), "abc123secretvalue") {
		t.Fatalf("failed redeploy = %d %s", w.Code, w.Body.String())
	}
	for _, c := range h.fake.Calls() {
		if strings.HasSuffix(c, "hx-svc-demo.service") {
			t.Fatalf("a failed build touched the running unit: %v", h.fake.Calls())
		}
	}
	h.fake.ResetCalls()
	h.fake.Jobs = func(j units.Job) units.JobResult {
		if strings.Contains(strings.Join(j.Exec, " "), "git pull") {
			return units.JobResult{Output: "Already up to date.\na1b2c3d\n"}
		}
		return units.JobResult{}
	}
	res := decode[map[string]any](t, h.call("POST", "/api/services/demo/redeploy", map[string]any{"pull": true}, 200).Data)
	var steps []string
	for _, s := range res["steps"].([]any) {
		steps = append(steps, s.(map[string]any)["step"].(string))
	}
	if res["commit"] != "a1b2c3d" || strings.Join(steps, ",") != "pull,preStart,stop,start" {
		t.Fatalf("redeploy = %v", res)
	}
	calls := strings.Join(h.fake.Calls(), ";")
	if !strings.HasPrefix(calls, "job hx-deploy-demo.service;job hx-deploy-demo.service;stop hx-svc-demo.service") {
		t.Fatalf("calls = %s", calls)
	}
	if tr := h.fake.Transient("hx-svc-demo.service"); tr == nil || !tr.SkipPreExec {
		t.Fatalf("the new unit runs preStart again: %+v", tr)
	}
	h.call("POST", "/api/services/demo/redeploy", map[string]any{"pull": "yes"}, 400)
}

func TestSnapshotETagInfoAndDroppedRoutes(t *testing.T) {
	h := newHarness(t)
	h.call("POST", "/api/services", map[string]any{"name": "a", "port": freePort(t), "startCommand": "run --api-key=sk-live-0123456789abcdefghij"}, 200)
	w := h.do("GET", "/api/snapshot", nil)
	etag := w.Header().Get("ETag")
	if w.Code != 200 || etag == "" || strings.Contains(w.Body.String(), "sk-live-0123456789abcdefghij") {
		t.Fatalf("snapshot = %d %s %s", w.Code, etag, w.Body.String())
	}
	var snap struct {
		Data map[string]any `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &snap)
	for _, k := range []string{"version", "server", "services", "groups", "attention", "watchdog", "notifications"} {
		if _, ok := snap.Data[k]; !ok {
			t.Fatalf("snapshot lacks %s", k)
		}
	}
	if strings.Contains(w.Body.String(), "uptimeSec") || strings.Contains(w.Body.String(), "lastCheckedAt") {
		t.Fatalf("snapshot carries volatile fields: %s", w.Body.String())
	}
	if w2 := h.do("GET", "/api/snapshot", nil, local, withHeader("If-None-Match", etag)); w2.Code != 304 || w2.Body.Len() != 0 {
		t.Fatalf("conditional snapshot = %d %q", w2.Code, w2.Body.String())
	}
	info := decode[map[string]any](t, h.call("GET", "/api/info", nil, 200).Data)
	if info["serviceCount"] != float64(1) || info["execMode"] != unitMode || info["proxyPrefix"] != "/proxy" {
		t.Fatalf("info = %v", info)
	}
	h.call("GET", "/api/reminders", nil, 410)
	h.call("POST", "/api/reminders/x/trigger", nil, 410)
	if e := h.call("GET", "/api/nope", nil, 404); e.Error != "未找到: GET /api/nope" {
		t.Fatalf("404 = %q", e.Error)
	}
	if w := h.do("GET", "/healthz", nil, remote); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"ok":true}` {
		t.Fatalf("healthz = %d %s", w.Code, w.Body.String())
	}
}
