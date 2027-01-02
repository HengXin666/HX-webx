// Tray state reduction, the close-window rule and the reconnect backoff
#include <QtTest>

#include "core/backoff.h"
#include "core/tray_state.h"

using namespace api;

namespace {
Service svc(const QString &name, Health h, bool online, bool pinned, const QString &text = QStringLiteral("x")) {
    Service s;
    s.name = name;
    s.health = h;
    s.online = online;
    s.pinned = pinned;
    s.statusText = text;
    return s;
}
App app(const QString &id, Health h, bool running, bool pinned) {
    App a;
    a.id = a.title = id;
    a.health = h;
    a.running = running;
    a.pinned = pinned;
    a.statusText = QStringLiteral("y");
    return a;
}
}  // namespace

class TrayStateTest : public QObject {
    Q_OBJECT
private slots:
    void daemonDown() {
        const auto s =
            tray::reduce(false, {svc("a", Health::Ok, true, true)}, {}, QStringLiteral("Connection refused"));
        QCOMPARE(s.level, tray::Level::DaemonDown);
        QVERIFY(s.tooltip.contains("Connection refused"));
        QCOMPARE(s.running, 0);
    }
    void allOk() {
        // stopped on purpose and unpinned, or offline and unpinned, is fine
        const auto s = tray::reduce(true,
                                    {svc("a", Health::Ok, true, true), svc("b", Health::Idle, false, false),
                                     svc("c", Health::Down, false, false)},
                                    {app("m", Health::Ok, true, true), app("n", Health::Idle, false, false)});
        QCOMPARE(s.level, tray::Level::Ok);
        QCOMPARE(s.running, 2);
        QVERIFY(s.tooltip.contains(QStringLiteral("一切正常")));
    }
    void failedUnpinnedNeedsALook() {
        const auto s = tray::reduce(true, {svc("a", Health::Warn, false, false, QStringLiteral("失败"))}, {});
        QCOMPARE(s.level, tray::Level::Attention);
        QCOMPARE(s.down, QStringList{QStringLiteral("a (失败)")});
    }
    void pinnedOffline() {
        const auto s = tray::reduce(true, {svc("a", Health::Idle, false, true)}, {});
        QCOMPARE(s.level, tray::Level::Attention);
    }
    void pinnedStartingIsNotDown() {
        const auto s = tray::reduce(true, {svc("a", Health::Busy, false, true)}, {app("m", Health::Busy, false, true)});
        QCOMPARE(s.level, tray::Level::Ok);
    }
    void apps() {
        QCOMPARE(tray::reduce(true, {}, {app("m", Health::Warn, false, false)}).level, tray::Level::Attention);
        QCOMPARE(tray::reduce(true, {}, {app("m", Health::Idle, false, true)}).level, tray::Level::Attention);
        QCOMPARE(tray::reduce(true, {}, {app("m", Health::Idle, false, false)}).level, tray::Level::Ok);
    }
    void tooltipCapsList() {
        QList<Service> many;
        for (int i = 0; i < 8; ++i) many << svc(QStringLiteral("s%1").arg(i), Health::Warn, false, false);
        const auto s = tray::reduce(true, many, {});
        QCOMPARE(s.down.size(), 8);
        QVERIFY(s.tooltip.contains(QStringLiteral("8 项需要处理")));
        QVERIFY(!s.tooltip.contains("s6"));
    }
    void equality() {
        const auto a = tray::reduce(true, {svc("a", Health::Ok, true, true)}, {});
        const auto b = tray::reduce(true, {svc("a", Health::Ok, true, true)}, {});
        QVERIFY(a == b);
        QVERIFY(!(a == tray::reduce(false, {}, {})));
    }
    void closeWindow() {
        QCOMPARE(tray::onWindowClosed(false, false), tray::CloseAction::Quit);
        QCOMPARE(tray::onWindowClosed(false, true), tray::CloseAction::Quit);
        QCOMPARE(tray::onWindowClosed(true, false), tray::CloseAction::HideFirstTime);
        QCOMPARE(tray::onWindowClosed(true, true), tray::CloseAction::Hide);
    }
    void backoff() {
        Backoff b;
        QList<int> seen;
        for (int i = 0; i < 9; ++i) seen << b.next();
        QCOMPARE(seen, (QList<int>{500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000}));
        b.reset();
        QCOMPARE(b.next(), 500);
    }
};

QTEST_GUILESS_MAIN(TrayStateTest)
#include "test_tray_state.moc"
