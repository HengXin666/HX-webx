// The tray's one-glance state, reduced from the connection and the last snapshot: all ok, something down, daemon down
#pragma once
#include <QList>
#include <QString>
#include <QStringList>

#include "api/types.h"

namespace tray {

enum class Level { Ok, Attention, DaemonDown };

struct State {
    Level level = Level::DaemonDown;
    QStringList down;  // what needs a look: "svc-a (失败)", "app: notes (失败)"
    int running = 0;   // services online plus apps running
    QString tooltip;
    bool operator==(const State &o) const { return level == o.level && down == o.down && running == o.running; }
};

// A service needs a look when it failed or degraded, or when it is pinned (the user wants it up) and not online; an
// app when its unit failed, or when it is pinned and not running. Stopped on purpose and unpinned is fine
State reduce(bool connected, const QList<api::Service> &services, const QList<api::App> &apps,
             const QString &connectionError = {});

QString levelName(Level l);

}  // namespace tray

namespace tray {

// What closing the main window does: without a tray the window could never come back, so closing quits
enum class CloseAction { Hide, HideFirstTime, Quit };
CloseAction onWindowClosed(bool trayAvailable, bool hintShown);

}  // namespace tray
