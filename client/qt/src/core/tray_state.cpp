#include "core/tray_state.h"

namespace tray {

QString levelName(Level l) {
    switch (l) {
        case Level::Ok: return QStringLiteral("ok");
        case Level::Attention: return QStringLiteral("attention");
        case Level::DaemonDown: return QStringLiteral("down");
    }
    return QStringLiteral("down");
}

State reduce(bool connected, const QList<api::Service> &services, const QList<api::App> &apps,
             const QString &connectionError) {
    State s;
    if (!connected) {
        s.level = Level::DaemonDown;
        s.tooltip = QStringLiteral("HX-Webx\n守护进程未运行") +
                    (connectionError.isEmpty() ? QString() : QStringLiteral(": ") + connectionError);
        return s;
    }
    for (const api::Service &v : services) {
        if (v.online) ++s.running;
        if (v.health == api::Health::Warn || (v.pinned && !v.online && v.health != api::Health::Busy))
            s.down << QStringLiteral("%1 (%2)").arg(v.name, v.statusText);
    }
    for (const api::App &a : apps) {
        if (a.running) ++s.running;
        if (a.health == api::Health::Warn || (a.pinned && !a.running && a.health != api::Health::Busy))
            s.down << QStringLiteral("应用 %1 (%2)").arg(a.title, a.statusText);
    }
    s.level = s.down.isEmpty() ? Level::Ok : Level::Attention;
    QString tip = QStringLiteral("HX-Webx · %1 个在运行").arg(s.running);
    if (s.down.isEmpty()) {
        tip += QStringLiteral("\n一切正常");
    } else {
        tip += QStringLiteral("\n%1 项需要处理:").arg(s.down.size());
        for (int i = 0; i < s.down.size() && i < 5; ++i) tip += QStringLiteral("\n· ") + s.down.at(i);
        if (s.down.size() > 5) tip += QStringLiteral("\n…");
    }
    s.tooltip = tip;
    return s;
}

}  // namespace tray

namespace tray {

CloseAction onWindowClosed(bool trayAvailable, bool hintShown) {
    if (!trayAvailable) return CloseAction::Quit;
    return hintShown ? CloseAction::Hide : CloseAction::HideFirstTime;
}

}  // namespace tray
