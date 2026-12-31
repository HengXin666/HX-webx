#!/usr/bin/env bash
# Switch the hx-webx container to the image CI built for a commit, without leaving it half-done:
# pull ghcr.io/hengxin666/hx-webx:<sha> and check its revision label first (nothing is built here),
# record the running image as hx-webx:previous and the units the running webx manages,
# recreate, wait for /healthz and for the new webx to claim every one of those units that still runs,
# roll back to previous when either never happens. Managed apps and services run in systemd --user,
# so none of them stops during the switch. See docs/UPGRADE.md
# Runs detached in a transient systemd --user unit, so it survives the panel (and whatever
# launched it from the panel) going down mid-switch. --foreground runs it in this shell.
# Rerunnable: hx-webx:latest only moves after a healthy switch, so a crash at any step
# leaves latest/previous pointing at images that worked, and the next run converges.
# usage: redeploy.sh [--foreground] [<commit>]   (default: HEAD of this checkout; it must be on main, where CI publishes)
# See .agents/notes/implemented/feature/2026-12-31-host-guard-and-safe-redeploy.md and
# .agents/notes/implemented/process/2027-01-01-image-built-in-ci.md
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
ADOPT_TIMEOUT="${HX_WEBX_ADOPT_TIMEOUT:-60}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/hx-webx"
LOG="$STATE_DIR/redeploy.log"
TOKEN_FILE="${HX_WEBX_TOKEN_FILE:-$HOME/.hxwebx/agent-token}"
REPO="${HX_WEBX_IMAGE_REPO:-hx-webx}"   # must match the default in docker-compose.yml image:
REMOTE="${HX_WEBX_IMAGE_REMOTE:-ghcr.io/hengxin666/hx-webx}"   # published by .github/workflows/gates.yml (job image)
mkdir -p "$STATE_DIR"

foreground=0
want=""
for a in "$@"; do
  case "$a" in
    --foreground) foreground=1 ;;
    -h|--help) echo "usage: $0 [--foreground] [<commit>]"; exit 0 ;;
    -*) echo "unknown argument: $a" >&2; exit 2 ;;
    *) [ -z "$want" ] || { echo "only one commit, got $want and $a" >&2; exit 2; }; want="$a" ;;
  esac
done

# The image tag is the full commit sha; a short sha or ref is resolved in this checkout
dirty=""
if [ -z "$want" ]; then
  VERSION="$(git -C "$ROOT" rev-parse --verify HEAD 2>/dev/null)" || { echo "not a git checkout: name the commit to deploy" >&2; exit 2; }
  git -C "$ROOT" diff --quiet HEAD -- 2>/dev/null || dirty=1
elif [[ "$want" =~ ^[0-9a-f]{40}$ ]]; then
  VERSION="$want"
else
  VERSION="$(git -C "$ROOT" rev-parse --verify "$want^{commit}" 2>/dev/null)" || { echo "unknown commit: $want" >&2; exit 2; }
fi

if [ "$foreground" = 0 ] && [ "${HX_WEBX_REDEPLOY_DETACHED:-}" != 1 ]; then
  unit="hx-webx-redeploy-$(date +%Y%m%d-%H%M%S)"
  env_args=(--setenv=HX_WEBX_REDEPLOY_DETACHED=1 --setenv=PATH="$PATH" --setenv=HOME="$HOME")
  for v in PORT DOCKER_HOST DOCKER_CONTEXT HX_WEBX_CONTAINER_NAME HX_WEBX_HEALTH_TIMEOUT HX_WEBX_ADOPT_TIMEOUT HX_WEBX_TOKEN_FILE HX_WEBX_IMAGE_REPO HX_WEBX_IMAGE_REMOTE XDG_STATE_HOME; do
    [ -n "${!v:-}" ] && env_args+=(--setenv="$v=${!v}")
  done
  systemd-run --user --collect --quiet --unit "$unit" --working-directory="$ROOT" \
    "${env_args[@]}" "$ROOT/scripts/redeploy.sh" "$VERSION"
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
  [ -n "${WORK:-}" ] && rm -rf "$WORK"
  if [ "$rc" -ne 0 ]; then say "EXIT rc=$rc during step: $step"; fi
}
trap on_exit EXIT

NEW="$REPO:${VERSION:0:7}"
say "START pid=$$ repo=$ROOT version=$VERSION"
[ -n "$dirty" ] && say "WARN this checkout has uncommitted changes; they are not in the CI image of $VERSION"

# Contract rule 8: the image comes from CI. A commit CI has not published (not on main, or its run not
# finished) stops here with nothing changed
step="pull"
say "== pull $REMOTE:$VERSION =="
if ! docker pull "$REMOTE:$VERSION"; then
  say "FAIL $REMOTE:$VERSION is not published; CI publishes each main commit once gates pass (job image). Nothing switched"
  exit 1
fi
rev="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$REMOTE:$VERSION")"
if [ "$rev" != "$VERSION" ]; then
  say "FAIL $REMOTE:$VERSION carries revision '${rev:-none}', not $VERSION. Nothing switched"
  exit 1
fi
docker tag "$REMOTE:$VERSION" "$NEW"
new_id="$(docker image inspect -f '{{.Id}}' "$NEW")"
say "pulled $NEW = $new_id (revision $rev)"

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

# What the running webx manages; the new one must claim each of these units that still runs.
# See .agents/notes/implemented/feature/2027-01-01-lossless-webx-upgrade.md
step="record units"
PRE="$STATE_DIR/adoption-pre.json"
WORK="$(mktemp -d)"
api_get() {
  curl -fsS -m 10 -H "authorization: Bearer $(cat "$TOKEN_FILE")" "http://127.0.0.1:${PORT}/api$1" -o "$2" 2>/dev/null || { rm -f "$2"; return 1; }
}
rm -f "$PRE"
if ! command -v python3 >/dev/null 2>&1; then
  say "WARN python3 not found: adoption gate off, only /healthz decides"
elif [ ! -r "$TOKEN_FILE" ]; then
  say "WARN no token at $TOKEN_FILE: adoption gate off, only /healthz decides"
elif ! curl -fs -m 5 -o /dev/null "$HEALTH_URL"; then
  say "running webx is not healthy: nothing to hand over"
else
  api_get /apps/claims "$WORK/claims.json" || { api_get /apps "$WORK/apps.json" || true; api_get /services "$WORK/services.json" || true; }
  if python3 "$ROOT/scripts/adoption.py" required --claims "$WORK/claims.json" --apps "$WORK/apps.json" --services "$WORK/services.json" >"$PRE"; then
    say "running webx manages: $(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(" ".join(d["units"]) or "nothing", "(from", d["source"] + ")")' "$PRE")"
  else
    rm -f "$PRE"
    say "WARN could not read what the running webx manages: adoption gate off"
  fi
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

live_units() {
  systemctl --user list-units --plain --no-legend --state=active,reloading,activating,deactivating 2>/dev/null | awk '{print $1}'
}

wait_adopted() {
  [ -s "$PRE" ] || return 0
  local deadline=$((SECONDS + ADOPT_TIMEOUT)) msg
  while :; do
    api_get /apps/claims "$WORK/post.json" || true
    live_units >"$WORK/live"
    if msg="$(python3 "$ROOT/scripts/adoption.py" check --pre "$PRE" --post "$WORK/post.json" --live "$WORK/live")"; then
      say "$msg"
      return 0
    fi
    if [ $SECONDS -ge $deadline ]; then
      say "not adopted within ${ADOPT_TIMEOUT}s: $msg"
      return 1
    fi
    sleep 2
  done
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
if switch_to "$NEW" && wait_healthy "$new_id" && wait_adopted; then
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
  say "FAIL $NEW never became healthy or did not adopt what the old webx managed; rolled back to previous ($prev_id), which is healthy"
  wait_adopted || say "WARN previous does not claim every unit either; they keep running in systemd --user"
  print_info
  step="rolled back"
  exit 1
fi
say "FAIL $NEW never became healthy AND rollback to previous is not healthy either; guard.sh keeps retrying $REPO:latest"
exit 2
