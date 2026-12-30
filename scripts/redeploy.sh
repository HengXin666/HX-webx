#!/usr/bin/env bash
# Rebuild and switch the hx-webx container without leaving it half-done:
# build first, record the running image as hx-webx:previous, recreate, wait for /healthz,
# roll back to previous when the new one never gets healthy.
# Runs detached in a transient systemd --user unit, so it survives the panel (and whatever
# launched it from the panel) going down mid-switch. --foreground runs it in this shell.
# Rerunnable: hx-webx:latest only moves after a healthy switch, so a crash at any step
# leaves latest/previous pointing at images that worked, and the next run converges.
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
HEALTH_TIMEOUT="${HX_WEBX_HEALTH_TIMEOUT:-120}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/hx-webx"
LOG="$STATE_DIR/redeploy.log"
TOKEN_FILE="${HX_WEBX_TOKEN_FILE:-$HOME/.hxwebx/agent-token}"
REPO="${HX_WEBX_IMAGE_REPO:-hx-webx}"   # must match the default in docker-compose.yml image:
mkdir -p "$STATE_DIR"

foreground=0
for a in "$@"; do
  case "$a" in
    --foreground) foreground=1 ;;
    -h|--help) echo "usage: $0 [--foreground]"; exit 0 ;;
    *) echo "unknown argument: $a" >&2; exit 2 ;;
  esac
done

if [ "$foreground" = 0 ] && [ "${HX_WEBX_REDEPLOY_DETACHED:-}" != 1 ]; then
  unit="hx-webx-redeploy-$(date +%Y%m%d-%H%M%S)"
  env_args=(--setenv=HX_WEBX_REDEPLOY_DETACHED=1 --setenv=PATH="$PATH" --setenv=HOME="$HOME")
  for v in PORT DOCKER_HOST DOCKER_CONTEXT HX_WEBX_CONTAINER_NAME HX_WEBX_HEALTH_TIMEOUT HX_WEBX_TOKEN_FILE HX_WEBX_IMAGE_REPO XDG_STATE_HOME; do
    [ -n "${!v:-}" ] && env_args+=(--setenv="$v=${!v}")
  done
  systemd-run --user --collect --quiet --unit "$unit" --working-directory="$ROOT" \
    "${env_args[@]}" "$ROOT/scripts/redeploy.sh"
  echo "unit: $unit"
  echo "log:  $LOG"
  echo "follow: journalctl --user -fu $unit   (or tail -f $LOG)"
  exit 0
fi

if [ "$foreground" = 1 ]; then
  exec > >(tee -a "$LOG") 2>&1
else
  exec >>"$LOG" 2>&1
fi
say() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }

# guard.sh takes the same lock, so it never "repairs" the container while we swap it.
exec 9>"$STATE_DIR/redeploy.lock"
flock -w 90 9 || { say "FAIL another redeploy or guard run holds $STATE_DIR/redeploy.lock"; exit 1; }

cd "$ROOT"
step="start"
# shellcheck disable=SC2329 # invoked by the EXIT trap
on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ]; then say "EXIT rc=$rc during step: $step"; fi
}
trap on_exit EXIT

if GIT_SHA="$(git rev-parse --short HEAD 2>/dev/null)"; then
  git diff --quiet HEAD -- 2>/dev/null || GIT_SHA="$GIT_SHA-dirty"
else
  GIT_SHA="${GIT_SHA:-nogit}"
fi
export GIT_SHA
NEW="$REPO:$GIT_SHA"
say "START pid=$$ repo=$ROOT sha=$GIT_SHA"

step="build"
say "== build $NEW =="
HX_WEBX_IMAGE="$NEW" compose build hx-webx
new_id="$(docker image inspect -f '{{.Id}}' "$NEW")"
say "built $NEW = $new_id"

step="record previous"
cur_id="$(docker inspect -f '{{.Image}}' "$NAME" 2>/dev/null)" || cur_id=""
if [ -n "$cur_id" ] && [ "$cur_id" != "$new_id" ] && curl -fs -m 5 -o /dev/null "$HEALTH_URL"; then
  docker tag "$cur_id" "$REPO:previous"
  say "previous = running image $cur_id"
elif docker image inspect "$REPO:previous" >/dev/null 2>&1; then
  # The running container is unhealthy or already the new image: keep the last known-good one.
  say "keep existing previous = $(docker image inspect -f '{{.Id}}' "$REPO:previous")"
elif docker image inspect "$REPO:latest" >/dev/null 2>&1 && [ "$(docker image inspect -f '{{.Id}}' "$REPO:latest")" != "$new_id" ]; then
  docker tag "$REPO:latest" "$REPO:previous"
  say "previous = $REPO:latest (no healthy container to read)"
else
  say "no previous image: a failed switch cannot roll back"
fi

# Remove whatever holds the container name: the old container and compose's
# "<id>_hx-webx" leftover from an interrupted recreate.
clear_name_holders() {
  local ids
  ids="$(printf '%s\n' "$1" | sed -n 's/.*already in use by container "\([0-9a-f]*\)".*/\1/p')"
  ids="$ids $(docker ps -aq --filter "name=^/${NAME}\$") $(docker ps -aq --filter "name=^/[0-9a-f]+_${NAME}\$")"
  # shellcheck disable=SC2086 # word-split the id list on purpose
  for id in $(printf '%s\n' $ids | cut -c1-12 | sort -u); do
    say "docker rm -f $id ($(docker inspect -f '{{.Name}}' "$id" 2>/dev/null || echo gone))"
    docker rm -f "$id" >/dev/null 2>&1 || true
  done
}

switch_to() {
  local img="$1" out
  if out="$(HX_WEBX_IMAGE="$img" compose up -d --no-build --force-recreate hx-webx 2>&1)"; then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$out"
    case "$out" in
      *"is already in use"*)
        say "name conflict, clearing and retrying once"
        clear_name_holders "$out"
        HX_WEBX_IMAGE="$img" compose up -d --no-build --force-recreate hx-webx || return 1
        ;;
      *) return 1 ;;
    esac
  fi
  # Tonight's failure mode: created but never started; restart policy ignores such a container.
  if [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" != true ]; then
    say "container not running after up, docker start $NAME"
    docker start "$NAME" >/dev/null || return 1
  fi
}

wait_healthy() {
  local want="$1" deadline=$((SECONDS + HEALTH_TIMEOUT)) running
  while [ $SECONDS -lt $deadline ]; do
    running="$(docker inspect -f '{{.Image}}' "$NAME" 2>/dev/null)" || running=""
    if [ "$running" = "$want" ] && curl -fs -m 5 -o /dev/null "$HEALTH_URL"; then
      say "healthy after $((HEALTH_TIMEOUT - deadline + SECONDS))s: $HEALTH_URL"
      return 0
    fi
    sleep 2
  done
  say "not healthy within ${HEALTH_TIMEOUT}s (container image ${running:-none}, want $want)"
  return 1
}

print_info() {
  [ -r "$TOKEN_FILE" ] || return 0
  local body
  body="$(curl -fsS -m 10 -H "authorization: Bearer $(cat "$TOKEN_FILE")" "http://127.0.0.1:${PORT}/api/info" 2>/dev/null)" || { say "/api/info unreachable"; return 0; }
  if command -v jq >/dev/null 2>&1; then
    say "/api/info $(printf '%s' "$body" | jq -c '{commit: .data.build.commit, cgroupTrapped: .data.cgroupTrapped}' 2>/dev/null)"
  else
    say "/api/info $(printf '%s' "$body" | head -c 400)"
  fi
}

step="switch"
say "== switch to $NEW =="
if switch_to "$NEW" && wait_healthy "$new_id"; then
  docker tag "$NEW" "$REPO:latest"
  say "OK running $NEW, $REPO:latest -> $new_id"
  print_info
  step="done"
  exit 0
fi

step="rollback"
if ! docker image inspect "$REPO:previous" >/dev/null 2>&1; then
  say "FAIL switch to $NEW failed and there is no $REPO:previous to roll back to"
  exit 1
fi
prev_id="$(docker image inspect -f '{{.Id}}' "$REPO:previous")"
say "== rollback to $REPO:previous ($prev_id) =="
if switch_to "$REPO:previous" && wait_healthy "$prev_id"; then
  docker tag "$REPO:previous" "$REPO:latest"
  say "FAIL $NEW never became healthy; rolled back to previous ($prev_id), which is healthy"
  print_info
  step="rolled back"
  exit 1
fi
say "FAIL $NEW never became healthy AND rollback to previous is not healthy either; guard.sh keeps retrying $REPO:latest"
exit 2
