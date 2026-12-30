#!/usr/bin/env bash
# One guard pass over the hx-webx container; hx-webx-guard.timer runs it every 30s.
#   missing          -> docker compose up -d --no-build (hx-webx:latest, the last image that passed /healthz)
#   exited/created   -> docker start
#   running/paused   -> 3 failed /healthz in a row -> docker restart, at most once per 5 minutes
# Docker's restart policy covers none of these: it ignores never-started containers,
# explicit stops and unhealthy status.
# Skips while scripts/redeploy.sh runs. Touch $STATE_DIR/guard.disabled to pause it.
# See .agents/notes/implemented/feature/2026-12-31-host-guard-and-safe-redeploy.md
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Honour COMPOSE_FILE or a local docker-compose.override.yml, as a bare `docker compose` in ROOT would
compose() {
  local files=()
  if [ -n "${COMPOSE_FILE:-}" ]; then
    IFS=: read -ra parts <<<"$COMPOSE_FILE"
    for f in "${parts[@]}"; do case "$f" in /*) files+=(-f "$f");; *) files+=(-f "$ROOT/$f");; esac; done
  else
    files=(-f "$ROOT/docker-compose.yml")
    [ -f "$ROOT/docker-compose.override.yml" ] && files+=(-f "$ROOT/docker-compose.override.yml")
  fi
  docker compose "${files[@]}" "$@"
}
NAME="${HX_WEBX_CONTAINER_NAME:-hx-webx}"
PORT="${PORT:-36000}"
HEALTH_URL="http://127.0.0.1:${PORT}/healthz"
FAIL_LIMIT="${HX_WEBX_GUARD_FAILS:-3}"
COOLDOWN="${HX_WEBX_GUARD_COOLDOWN:-300}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/hx-webx"
STATE="$STATE_DIR/guard.state"
LOG="$STATE_DIR/guard.log"
mkdir -p "$STATE_DIR"

[ -e "$STATE_DIR/guard.disabled" ] && exit 0

fails=0 last_action=0 last_restart=0 last_note=""
if [ -r "$STATE" ]; then
  while IFS='=' read -r k v; do
    case "$k" in
      fails) fails="$v" ;;
      last_action) last_action="$v" ;;
      last_restart) last_restart="$v" ;;
      last_note) last_note="$v" ;;
    esac
  done <"$STATE"
fi
save() { printf 'fails=%s\nlast_action=%s\nlast_restart=%s\nlast_note=%s\n' "$fails" "$last_action" "$last_restart" "$last_note" >"$STATE.tmp" && mv "$STATE.tmp" "$STATE"; }
log() { printf '%s reason="%s" action="%s" result="%s"\n' "$(date '+%F %T')" "$1" "$2" "$3" >>"$LOG"; }
# For conditions that repeat every pass (docker down, cooldown): log only when it changes.
note() { [ "$last_note" = "$1" ] || log "$1" none "-"; last_note="$1"; save; }
act() {
  local reason="$1" out rc=0
  shift
  out="$("$@" 2>&1)" || rc=$?
  log "$reason" "$*" "$([ $rc -eq 0 ] && echo ok || echo "rc=$rc $(printf '%s' "$out" | tail -n 1)")"
  last_action="$(date +%s)" last_note=""
  return $rc
}

if command -v systemctl >/dev/null 2>&1 &&
  [ -n "$(systemctl --user list-units --no-legend --state=active,activating 'hx-webx-redeploy-*' 2>/dev/null)" ]; then
  exit 0
fi
# Same lock as redeploy.sh: never step in while a foreground redeploy swaps the container.
exec 9>"$STATE_DIR/redeploy.lock"
flock -n 9 || exit 0

if ! docker info >/dev/null 2>&1; then
  note "docker daemon unreachable"
  exit 0
fi

status="$(docker inspect -f '{{.State.Status}}' "$NAME" 2>/dev/null)" || status=missing
case "$status" in
  missing)
    fails=0
    act "container missing" compose up -d --no-build hx-webx || true
    ;;
  created | exited)
    fails=0
    act "container $status" docker start "$NAME" || true
    ;;
  dead)
    fails=0
    act "container dead" docker rm -f "$NAME" || true
    act "container dead" compose up -d --no-build hx-webx || true
    ;;
  running | paused)
    if curl -fs -m 5 -o /dev/null "$HEALTH_URL"; then
      [ "$fails" -gt 0 ] && log "healthz ok after $fails failure(s)" none "-"
      fails=0 last_note=""
    else
      fails=$((fails + 1))
      if [ "$fails" -ge "$FAIL_LIMIT" ]; then
        if [ $(($(date +%s) - last_restart)) -lt "$COOLDOWN" ]; then
          note "healthz failing, restart cooldown"
        else
          # docker restart does not reliably stop a frozen (paused) container.
          [ "$status" = paused ] && act "container paused" docker unpause "$NAME" || true
          act "healthz failed $fails times ($status)" docker restart "$NAME" || true
          fails=0 last_restart="$(date +%s)"
        fi
      fi
    fi
    ;;
  *) ;; # restarting / removing: docker is already acting on it
esac
save
