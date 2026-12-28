#!/usr/bin/env bash
# Make the panel come back after a reboot (Docker enabled at boot, container restart policy) and link the webx CLI.
# Idempotent: each step checks first and only changes what is missing. Never restarts the container.
set -euo pipefail

NAME="${HX_WEBX_CONTAINER_NAME:-hx-webx}"
POLICY="${HX_WEBX_RESTART_POLICY:-unless-stopped}"
SUDO=""
[ "$(id -u)" -ne 0 ] && SUDO="sudo"

say() { printf '[install-autostart] %s\n' "$*"; }

# The webx CLI for agents: one command to run a service on a panel-chosen port
bin="$HOME/.local/bin"
mkdir -p "$bin"
ln -sfn "$(cd "$(dirname "$0")" && pwd)/webx" "$bin/webx"
say "webx CLI linked at $bin/webx (make sure $bin is on PATH)"

if ! command -v systemctl >/dev/null 2>&1; then
  say "systemctl not found; enable the Docker daemon at boot with your init system, then rerun"
  exit 1
fi

state="$(systemctl is-enabled docker.service 2>/dev/null || true)"
if [ "$state" = "enabled" ]; then
  say "docker.service already enabled at boot"
else
  say "docker.service is '${state:-unknown}', enabling it"
  $SUDO systemctl enable docker.service
  say "docker.service now $(systemctl is-enabled docker.service 2>/dev/null || true)"
fi

if ! command -v docker >/dev/null 2>&1; then
  say "docker CLI not found; cannot check the container restart policy"
  exit 1
fi
if ! docker inspect "$NAME" >/dev/null 2>&1; then
  say "container $NAME not found; create it with: docker compose up -d"
  exit 1
fi

current="$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$NAME")"
if [ "$current" = "always" ] || [ "$current" = "unless-stopped" ]; then
  say "container $NAME restart policy already '$current'"
else
  say "container $NAME restart policy is '${current:-none}', setting '$POLICY' (no restart happens)"
  docker update --restart "$POLICY" "$NAME" >/dev/null
  say "container $NAME restart policy now $(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$NAME")"
fi

autostart="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$NAME" | sed -n 's/^HX_WEBX_AUTOSTART=//p')"
if [ "$autostart" = "false" ]; then
  say "note: HX_WEBX_AUTOSTART=false in $NAME, so the autostart plan will not run after boot (change it in docker-compose.yml)"
else
  say "HX_WEBX_AUTOSTART is ${autostart:-unset (on)}; the autostart plan runs after the panel starts"
fi
say "done"
