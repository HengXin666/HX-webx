#!/usr/bin/env bash
# Install (or --uninstall) the hx-webx guard as a systemd --user timer.
# Never runs `systemctl --user daemon-reload`: new unit files are loaded on demand by
# `start`, and `enable --no-reload` only writes the wants/ symlink for the next boot.
# When the units were already loaded and changed on disk, it says so and leaves the reload to you.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
SVC=hx-webx-guard.service
TIMER=hx-webx-guard.timer

say() { printf '[install-guard] %s\n' "$*"; }

if [ "${1:-}" = "--uninstall" ]; then
  systemctl --user stop "$TIMER" "$SVC" 2>/dev/null || true
  systemctl --user disable --no-reload "$TIMER" 2>/dev/null || true
  rm -f "$UNIT_DIR/$SVC" "$UNIT_DIR/$TIMER"
  say "stopped and removed $TIMER and $SVC (their stale entries leave systemd at the next daemon-reload or login)"
  exit 0
fi
[ $# -eq 0 ] || { echo "usage: $0 [--uninstall]" >&2; exit 2; }

chmod +x "$ROOT/scripts/guard.sh"
# The guard runs inside the user manager, whose groups were fixed when it started.
if ! systemd-run --user --wait --quiet --collect docker info >/dev/null 2>&1; then
  say "warning: docker is not reachable from the systemd --user manager (not in the docker group, or joined it after"
  say "  the manager started: log out of every session or reboot); until then the guard cannot act"
fi

mkdir -p "$UNIT_DIR"
sed "s|@GUARD@|$ROOT/scripts/guard.sh|" "$ROOT/scripts/systemd/$SVC" >"$UNIT_DIR/$SVC"
cp "$ROOT/scripts/systemd/$TIMER" "$UNIT_DIR/$TIMER"
say "wrote $UNIT_DIR/$SVC (ExecStart=$ROOT/scripts/guard.sh) and $TIMER"

if [ "$(systemctl --user show -p NeedDaemonReload --value "$SVC" "$TIMER" | sort -u | tr -d '\n')" != "no" ]; then
  say "the units were already loaded and changed on disk; run this yourself to pick them up:"
  say "  systemctl --user daemon-reload && systemctl --user restart $TIMER"
fi

# enable --no-reload prints a harmless "changed on disk" warning for units it has not loaded yet
systemctl --user enable --no-reload "$TIMER" 2> >(grep -v "changed on disk" >&2)
systemctl --user start "$TIMER"
say "$TIMER: $(systemctl --user is-active "$TIMER")"; systemctl --user list-timers --no-pager "$TIMER" | sed -n 2p

if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != "yes" ]; then
  say "linger is off: the guard only runs while you are logged in. To run it from boot:"
  say "  loginctl enable-linger $(id -un)"
fi
say "log: ${XDG_STATE_HOME:-$HOME/.local/state}/hx-webx/guard.log   pause: touch ${XDG_STATE_HOME:-$HOME/.local/state}/hx-webx/guard.disabled"
