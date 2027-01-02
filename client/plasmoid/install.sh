#!/bin/sh
# Installs or upgrades the HX-Webx panel widget for the current user (no root). Then: panel -> Add Widgets -> "HX-Webx".
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
if kpackagetool6 -t Plasma/Applet -s org.hx.webx >/dev/null 2>&1; then
    kpackagetool6 -t Plasma/Applet -u "$dir"
else
    kpackagetool6 -t Plasma/Applet -i "$dir"
fi
echo "installed org.hx.webx; a running panel picks it up after: systemctl --user restart plasma-plasmashell (or log out and in)"
