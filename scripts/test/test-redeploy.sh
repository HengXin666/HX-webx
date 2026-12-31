#!/usr/bin/env bash
# scripts/redeploy.sh against a fake docker, a fake webx API and a fake systemctl: the adoption gate keeps a
# new image only when it claims every unit the old webx managed that still runs, and rolls back otherwise
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
pass=0; fail=0
ok() { if [ "$2" = 0 ]; then pass=$((pass + 1)); echo "  OK   $1"; else fail=$((fail + 1)); echo "  FAIL $1"; fi; }

PORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
BASE="$(mktemp -d)"
export FAKE="$BASE/fake"
mkdir -p "$BASE/bin" "$FAKE"
ln -s "$HERE/fake-docker" "$BASE/bin/docker"
ln -s "$HERE/fake-systemctl" "$BASE/bin/systemctl"
python3 "$HERE/fake-webx.py" "$PORT" & server=$!
trap 'kill $server 2>/dev/null; [ -n "${KEEP:-}" ] && echo "$BASE" || rm -rf "$BASE"' EXIT
for _ in $(seq 1 50); do curl -s -o /dev/null "http://127.0.0.1:$PORT/healthz" && break; sleep 0.1; done
echo token >"$BASE/token"

claims() { printf '{"ok":true,"data":{"systemd":{"available":true},"ready":%s,"units":[%s],"orphans":[]}}' "$1" "$2"; }

# Old image "old" runs and is latest; CI published "new" as the image of commit $SHA
SHA=0123456789abcdef0123456789abcdef01234567
REMOTE=ghcr.io/hengxin666/hx-webx
reset() {
  rm -rf "$FAKE"; mkdir -p "$FAKE/images" "$FAKE/ids" "$FAKE/registry" "$FAKE/labels"
  touch "$FAKE/ids/old"; echo old >"$FAKE/images/hx-webx:latest"; echo old >"$FAKE/running"
  echo new >"$FAKE/registry/${REMOTE//\//_}:$SHA"; echo "$SHA" >"$FAKE/labels/new"
  printf '%s\n' hx-app-hako.service hx-app-svc-web.service hxwebx-api-abc.scope >"$FAKE/live"
}
run() {
  PATH="$BASE/bin:$PATH" PORT="$PORT" HX_WEBX_TOKEN_FILE="$BASE/token" XDG_STATE_HOME="$BASE/state" \
    HX_WEBX_HEALTH_TIMEOUT=4 HX_WEBX_ADOPT_TIMEOUT=3 "$ROOT/scripts/redeploy.sh" --foreground "${1:-$SHA}" >"$BASE/out" 2>&1
}
untouched() { [ "$(cat "$FAKE/running")" = old ] && [ "$(latest)" = old ] && [ ! -f "$FAKE/images/hx-webx:previous" ] && ! grep -q 'compose.* up ' "$FAKE/calls"; }
latest() { cat "$FAKE/images/hx-webx:latest"; }
ALL='"hx-app-hako.service","hx-app-svc-web.service","hxwebx-api-abc.scope"'

echo "new claims everything the old one managed"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
claims true "$ALL" >"$FAKE/api-apps_claims-new.json"
run; rc=$?
ok "exit 0" "$rc"
ok "new is running and latest" "$([ "$(cat "$FAKE/running")" = new ] && [ "$(latest)" = new ] && echo 0 || echo 1)"
ok "old is kept as previous" "$([ "$(cat "$FAKE/images/hx-webx:previous")" = old ] && echo 0 || echo 1)"
ok "the CI image is pulled by commit and tagged locally, nothing is built" "$(grep -q "docker pull $REMOTE:$SHA" "$FAKE/calls" && [ "$(cat "$FAKE/images/hx-webx:${SHA:0:7}")" = new ] && ! grep -q 'compose.* build' "$FAKE/calls" && echo 0 || echo 1)"

echo "CI has not published the commit"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
run fedcba9876543210fedcba9876543210fedcba98; rc=$?
ok "exit 1 and nothing switched" "$([ "$rc" = 1 ] && untouched && echo 0 || echo 1)"
ok "log says it is not published" "$(grep -q 'is not published' "$BASE/state/hx-webx/redeploy.log" && echo 0 || echo 1)"

echo "the pulled image carries another revision"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
echo 1111111111111111111111111111111111111111 >"$FAKE/labels/new"
run; rc=$?
ok "exit 1 and nothing switched" "$([ "$rc" = 1 ] && untouched && echo 0 || echo 1)"

echo "new misses a unit that still runs"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
claims true '"hx-app-hako.service","hxwebx-api-abc.scope"' >"$FAKE/api-apps_claims-new.json"
run; rc=$?
ok "exit 1" "$([ "$rc" = 1 ] && echo 0 || echo 1)"
ok "rolled back: old runs and stays latest" "$([ "$(cat "$FAKE/running")" = old ] && [ "$(latest)" = old ] && echo 0 || echo 1)"
ok "log names the missing unit" "$(grep -q 'does not claim 1/3: hx-app-svc-web.service' "$BASE/state/hx-webx/redeploy.log" && echo 0 || echo 1)"

echo "new never finishes adopting"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
claims false "$ALL" >"$FAKE/api-apps_claims-new.json"
run; rc=$?
ok "not ready rolls back" "$([ "$rc" = 1 ] && [ "$(cat "$FAKE/running")" = old ] && echo 0 || echo 1)"

echo "a unit that exited during the switch is not required"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
claims true '"hx-app-hako.service","hxwebx-api-abc.scope"' >"$FAKE/api-apps_claims-new.json"
printf '%s\n' hx-app-hako.service hxwebx-api-abc.scope >"$FAKE/live"
run; rc=$?
ok "exit 0" "$rc"

echo "old webx from before /api/apps/claims: read /api/apps and /api/services"
reset
printf '{"ok":true,"data":{"apps":[{"id":"hako","units":["hx-app-hako.service"]}],"orphans":[{"unit":"hx-app-stray.service"}]}}' >"$FAKE/api-apps-old.json"
printf '{"ok":true,"data":[{"name":"api","run":{"state":"running","cgroup":{"status":"escaped","path":"/../../user.slice/user-1000.slice/user@1000.service/app.slice/hxwebx-api-abc.scope"}}},{"name":"off","run":{"state":"stopped"}}]}' >"$FAKE/api-services-old.json"
claims true '"hx-app-hako.service"' >"$FAKE/api-apps_claims-new.json"
run; rc=$?
ok "the scope service is required: missing it rolls back" "$([ "$rc" = 1 ] && grep -q 'does not claim 1/2: hxwebx-api-abc.scope' "$BASE/state/hx-webx/redeploy.log" && echo 0 || echo 1)"
reset
printf '{"ok":true,"data":{"apps":[{"id":"hako","units":["hx-app-hako.service"]}],"orphans":[]}}' >"$FAKE/api-apps-old.json"
printf '{"ok":true,"data":[{"name":"api","run":{"state":"running","cgroup":{"status":"escaped","path":"/user.slice/hxwebx-api-abc.scope"}}}]}' >"$FAKE/api-services-old.json"
claims true '"hx-app-hako.service","hxwebx-api-abc.scope"' >"$FAKE/api-apps_claims-new.json"
run; rc=$?
ok "claimed by the new webx: switch kept" "$([ "$rc" = 0 ] && [ "$(latest)" = new ] && echo 0 || echo 1)"

echo "the gate authenticates with the agent token"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
claims true '"hx-app-hako.service"' >"$FAKE/api-apps_claims-new.json"
echo wrong >"$BASE/token.other"
PATH="$BASE/bin:$PATH" PORT="$PORT" HX_WEBX_TOKEN_FILE="$BASE/token.other" XDG_STATE_HOME="$BASE/state" \
  HX_WEBX_HEALTH_TIMEOUT=4 HX_WEBX_ADOPT_TIMEOUT=3 "$ROOT/scripts/redeploy.sh" --foreground "$SHA" >"$BASE/out" 2>&1
ok "a rejected token turns the gate off and the log says so" "$(grep -q 'could not read what the running webx manages' "$BASE/state/hx-webx/redeploy.log" && echo 0 || echo 1)"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
claims true '"hx-app-hako.service"' >"$FAKE/api-apps_claims-new.json"
run; rc=$?
ok "with the token the gate reads both sides and rolls back the short claim" "$([ "$rc" = 1 ] && grep -q 'does not claim 2/3' "$BASE/state/hx-webx/redeploy.log" && echo 0 || echo 1)"

echo "new never gets healthy"
reset
claims true "$ALL" >"$FAKE/api-apps_claims-old.json"
touch "$FAKE/unhealthy-new"
run; rc=$?
ok "unhealthy rolls back" "$([ "$rc" = 1 ] && [ "$(cat "$FAKE/running")" = old ] && echo 0 || echo 1)"

[ "$fail" -gt 0 ] && cat "$BASE/state/hx-webx/redeploy.log"
echo "结果: $pass 通过 / $fail 失败"
[ "$fail" = 0 ]
