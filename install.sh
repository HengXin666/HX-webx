#!/usr/bin/env bash
# Installs hx-webxd for the current user: versioned layout, systemd --user units, socket and daemon enabled for login
set -Eeuo pipefail

usage() {
	cat <<'EOF'
usage:
  install.sh [--version TAG | --from FILE|URL] [--sha256 HEX] [--listen 127.0.0.1:PORT] [--no-start]
  install.sh --uninstall [--purge]

Installs a CI release (a .tar.gz with hx-webxd and web/, or a bare binary; never builds) into ~/.local/lib/hx-webx/versions/<v>/ with current/previous links.
Running it again with the installed version only rewrites unit files; with a new version it hands over to
`hx-webxd upgrade` (lossless, automatic rollback). --uninstall removes the program and its units and leaves the
database, state and every managed service or app alone; --purge also deletes data and state and stops the managed
units in hx-webx-svc.slice and hx-webx-app.slice.
Writing changed unit files runs `systemctl --user daemon-reload` once.
EOF
}

REPO="HengXin666/HX-webx"
ROOT="${HX_WEBX_ROOT:-$HOME/.local/lib/hx-webx}"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/hx-webx"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/hx-webx"
UNITDIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
LISTEN="127.0.0.1:36100"
FROM="" SHA="" TAG="" START=1 UNINSTALL=0 PURGE=0

while [ $# -gt 0 ]; do
	case "$1" in
	--version) TAG="$2"; shift 2 ;;
	--from) FROM="$2"; shift 2 ;;
	--sha256) SHA="$2"; shift 2 ;;
	--listen) LISTEN="$2"; shift 2 ;;
	--no-start) START=0; shift ;;
	--uninstall) UNINSTALL=1; shift ;;
	--purge) PURGE=1; shift ;;
	-h | --help) usage; exit 0 ;;
	*) echo "install.sh: unknown argument $1" >&2; usage >&2; exit 2 ;;
	esac
done

log() { printf 'install.sh: %s\n' "$*"; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
ctl() { systemctl --user "$@"; }

UNITS=(hx-webx.socket hx-webxd.service hx-webxd-safe.service hx-webxd-recover.service)
SLICES=(hx-webx.slice hx-webx-svc.slice hx-webx-app.slice)

uninstall() {
	ctl disable --now hx-webx.socket hx-webxd.service 2>/dev/null || true
	ctl stop hx-webxd-safe.service hx-webxd-recover.service 2>/dev/null || true
	for u in "${UNITS[@]}"; do rm -f "$UNITDIR/$u"; done
	if [ "$PURGE" = 1 ]; then
		log "purge: stopping managed units in hx-webx-svc.slice and hx-webx-app.slice"
		ctl stop hx-webx-svc.slice hx-webx-app.slice 2>/dev/null || true
		for s in "${SLICES[@]}"; do rm -f "$UNITDIR/$s"; done
		rm -rf "$DATA" "$STATE"
	fi
	ctl daemon-reload
	ctl reset-failed "${UNITS[@]}" 2>/dev/null || true
	rm -rf "$ROOT"
	if [ "$PURGE" = 1 ]; then
		log "removed program, units, data and state"
	else
		log "removed program and units; kept $DATA, $STATE, the slices and every managed unit"
	fi
}

arch() {
	case "$(uname -m)" in
	x86_64) echo amd64 ;;
	aarch64 | arm64) echo arm64 ;;
	*) die "unsupported architecture $(uname -m)" ;;
	esac
}

# fetch <from> <dst>: copies a file or downloads a URL
fetch() {
	case "$1" in
	http://* | https://*) curl -fsSL --retry 3 -o "$2" "$1" ;;
	*) cp -- "$1" "$2" ;;
	esac
}

# set_link <link> <target>: atomic switch by renaming a fresh symlink over the old one
set_link() {
	ln -sfn "$2" "$1.tmp-$$"
	mv -T "$1.tmp-$$" "$1"
}

wait_ready() {
	for _ in $(seq 1 120); do
		if curl -fsS --max-time 2 "http://$LISTEN/health/ready" >/dev/null 2>&1; then
			log "ready on http://$LISTEN ($("$ROOT/current/hx-webxd" version))"
			return 0
		fi
		sleep 0.5
	done
	ctl status --no-pager hx-webxd.service hx-webx.socket || true
	journalctl --user -u hx-webxd.service -n 30 --no-pager || true
	die "hx-webxd did not become ready within 60s"
}

install() {
	command -v systemctl >/dev/null || die "needs systemd"
	command -v sha256sum >/dev/null || die "needs sha256sum"
	if [ -z "$FROM" ]; then
		[ -n "$TAG" ] || die "give --version TAG or --from FILE|URL"
		FROM="https://github.com/$REPO/releases/download/$TAG/hx-webxd_${TAG}_linux_$(arch).tar.gz"
	fi
	mkdir -p "$ROOT/versions" "$DATA" "$STATE" "$UNITDIR"
	chmod 700 "$DATA" "$STATE"
	stage="$(mktemp -d "$ROOT/versions/.staging-XXXXXX")"
	trap 'rm -rf "$stage"' EXIT
	fetch "$FROM" "$stage/.download"
	if [ -z "$SHA" ]; then
		fetch "$FROM.sha256" "$stage/.sum" || die "no --sha256 and no $FROM.sha256"
		SHA="$(awk '{print $1; exit}' "$stage/.sum")"
		rm -f "$stage/.sum"
	fi
	echo "$SHA  $stage/.download" | sha256sum -c --quiet - || die "checksum mismatch for $FROM"
	# A release archive holds hx-webxd and web/ at its top; a bare binary is the daemon alone
	if gzip -t "$stage/.download" 2>/dev/null; then
		tar -xzf "$stage/.download" -C "$stage" --no-same-owner
		rm -f "$stage/.download"
	else
		mv "$stage/.download" "$stage/hx-webxd"
	fi
	[ -f "$stage/hx-webxd" ] || die "$FROM holds no hx-webxd"
	chmod 755 "$stage" "$stage/hx-webxd"
	ver="$("$stage/hx-webxd" version)"
	cur=""
	[ -L "$ROOT/current" ] && cur="$(basename "$(readlink "$ROOT/current")")"

	if [ -n "$cur" ] && [ "$cur" != "$ver" ]; then
		log "installed $cur, handing over to hx-webxd upgrade for $ver"
		"$ROOT/current/hx-webxd" start >/dev/null 2>&1 || true
		tar -czf "$stage.tar.gz" -C "$stage" .
		trap 'rm -rf "$stage" "$stage.tar.gz"' EXIT
		"$ROOT/current/hx-webxd" upgrade --from "$stage.tar.gz" --sha256 "$(sha256sum "$stage.tar.gz" | cut -d' ' -f1)"
	elif [ -z "$cur" ]; then
		"$stage/hx-webxd" check --data-dir "$DATA"
		rm -rf "$ROOT/versions/$ver"
		mv -T "$stage" "$ROOT/versions/$ver"
		set_link "$ROOT/current" "versions/$ver"
		log "installed $ver into $ROOT/versions/$ver"
	else
		log "$ver already installed; refreshing unit files"
	fi

	changed="$("$ROOT/current/hx-webxd" unit-files --root "$ROOT" --data-dir "$DATA" --listen "$LISTEN" --out "$UNITDIR")"
	if [ -n "$changed" ]; then
		printf '%s\n' "$changed"
		ctl daemon-reload
	fi
	ctl enable hx-webx.socket hx-webxd.service
	if [ "$START" = 1 ]; then
		"$ROOT/current/hx-webxd" start
		wait_ready
	fi
}

if [ "$UNINSTALL" = 1 ]; then
	uninstall
else
	install
fi
