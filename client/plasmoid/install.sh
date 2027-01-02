#!/bin/sh
# Installs or upgrades the HX-Webx panel widget for the current user (no root). Then: panel -> Add Widgets -> "HX-Webx".
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
if kpackagetool6 -t Plasma/Applet -s org.hx.webx >/dev/null 2>&1; then
    kpackagetool6 -t Plasma/Applet -u "$dir"
else
    kpackagetool6 -t Plasma/Applet -i "$dir"
fi
# metadata Icon=hx-webx: put the icon in the user's hicolor theme too, so the widget list shows it without the Qt client installed
icons="$dir/../qt/assets/icons"
for size in 16 22 24 32 48 64 128 256 512; do
    [ -f "$icons/hx-webx-$size.png" ] || continue
    mkdir -p "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/${size}x${size}/apps"
    cp "$icons/hx-webx-$size.png" "${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor/${size}x${size}/apps/hx-webx.png"
done
echo "installed org.hx.webx; a running panel picks it up after: systemctl --user restart plasma-plasmashell (or log out and in)"
