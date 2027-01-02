// Login autostart through the XDG autostart entry $XDG_CONFIG_HOME/autostart/hx-webx-client.desktop
#pragma once
#include <QString>

namespace autostart {
QString desktopFilePath();
bool enabled();
// The entry for an executable; an AppImage passes its stable $APPIMAGE path, not the mount
QString desktopEntry(const QString &exec);
bool setEnabled(bool on, QString *error);
}  // namespace autostart
