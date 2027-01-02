// The tray icon: the app mark with a status dot (ok, attention), greyed with a hollow dot when the daemon is down
#pragma once
#include <QIcon>

#include "core/tray_state.h"

namespace tray {
QIcon appIcon();
QImage renderStatus(Level level, int size, qreal dpr = 1.0);
QIcon statusIcon(Level level);
}  // namespace tray
