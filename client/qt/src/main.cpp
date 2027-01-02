// hx-webx-client: tray client of hx-webxd; see .agents/notes/implemented/feature/2027-01-02-qt-tray-client.md
#include <QApplication>
#include <QCommandLineParser>
#include <QQmlApplicationEngine>
#include <QQmlContext>
#include <QQuickStyle>
#include <QQuickWindow>
#include <memory>

#include "hxwebx_version.h"

#include "app/screenshot.h"
#include "app/single_instance.h"
#include "core/app_settings.h"
#include "core/backend.h"
#include "core/tray_state.h"
#include "tray/tray_controller.h"
#include "tray/tray_icon.h"

#include <HxUi/HxUi.h>
#include <update/swap_guard.h>
#include <update/updater.h>

namespace {

void raise(QQuickWindow *w) {
    if (!w) return;
    w->show();
    if (w->visibility() == QWindow::Minimized) w->showNormal();
    w->raise();
    w->requestActivate();
}

}  // namespace

int main(int argc, char *argv[]) {
    // an update that does not confirm within its attempts puts the previous AppImage back
    const QString swapRecord = hxui::update::swapRecordForAppImage(QStringLiteral("HX-Webx"));
    if (qEnvironmentVariableIsSet("APPIMAGE")) {
        const auto g = hxui::update::guardStartup(swapRecord, qEnvironmentVariable("APPIMAGE"));
        if (g.verdict == hxui::update::StartupVerdict::RolledBack)
            return hxui::HxUpdater::startDetachedClean(g.restartPath) ? 0 : 1;
    }

    QApplication app(argc, argv);
    QApplication::setOrganizationName("HX");
    QApplication::setApplicationName("hx-webx-client");
    QApplication::setApplicationDisplayName("HX-Webx");
    QApplication::setApplicationVersion(HXWEBX_VERSION);
    QApplication::setDesktopFileName("hx-webx-client");
    // closing the window hides it to the tray; 退出 in the tray (or closing without a tray) quits
    QApplication::setQuitOnLastWindowClosed(false);

    QCommandLineParser cli;
    cli.setApplicationDescription("hx-webx 桌面客户端");
    cli.addHelpOption();
    cli.addVersionOption();
    const QCommandLineOption hidden("hidden", "Start in the tray without showing the window.");
    const QCommandLineOption theme("theme", "Theme for this session: system, dark or light.", "theme");
    const QCommandLineOption page("page", "Open on a page: services, groups, apps, events, settings.", "page");
    const QCommandLineOption shot("screenshot", "Render the window to <png> and exit.", "png");
    const QCommandLineOption fixture("fixture", "Show the daemon as answered by the JSON files in <dir>.", "dir");
    const QCommandLineOption fixtureDown("fixture-down", "Show the daemon-down state (screenshots).");
    const QCommandLineOption size("size", "Window size WxH.", "size");
    cli.addOptions({hidden, theme, page, shot, fixture, fixtureDown, size});
    cli.process(app);
    const bool screenshot = cli.isSet(shot);

    SingleInstance single(SingleInstance::defaultName());
    if (!screenshot) {
        if (single.notifyRunning()) return 0;
        single.listen();
    }

    QQuickStyle::setStyle("Basic");
    hxui::init(app);
    QApplication::setWindowIcon(tray::appIcon());

    AppSettings settings;
    if (cli.isSet(theme)) settings.overrideTheme(cli.value(theme));
    if (!screenshot && settings.applyAutostartDefault()) qInfo("[autostart] 已默认开启登录时启动");

    Backend backend;

    // Self-update (HX-UI-Qt HxUpdater): client-v* releases of HX-webx; only the UI is replaced, the daemon keeps
    // running
    hxui::HxUpdater updater;
    updater.setProperty("owner", QStringLiteral("HengXin666"));
    updater.setProperty("repo", QStringLiteral("HX-webx"));
    updater.setProperty("currentVersion", QStringLiteral(HXWEBX_VERSION));
    updater.setProperty("tagPrefix", QStringLiteral("client-v"));
    updater.setProperty("assetPattern", QStringLiteral("HX-Webx-{version}-{arch}.AppImage"));
    updater.setProperty("urlEnv", QStringLiteral("HX_WEBX_UPDATE_URL"));
    updater.setProperty("stableLink", QStringLiteral("HX-Webx.AppImage"));
    updater.setProperty("desktopFiles", QStringList{QStringLiteral("{config}/autostart/hx-webx-client.desktop"),
                                                    QStringLiteral("{data}/applications/hx-webx-client.desktop")});
    updater.setProperty("handleRestart", false);
    updater.setSettingsGroup(QStringLiteral("update"));
    QString restartPath;
    QObject::connect(&updater, &hxui::HxUpdater::restartRequested, &app, [&restartPath](const QString &path) {
        restartPath = path;
        QCoreApplication::quit();
    });

    QQmlApplicationEngine engine;
    engine.rootContext()->setContextProperty("backend", &backend);
    engine.rootContext()->setContextProperty("appSettings", &settings);
    engine.rootContext()->setContextProperty("appUpdater", &updater);
    engine.rootContext()->setContextProperty("clientVersion", QStringLiteral(HXWEBX_VERSION));
    engine.rootContext()->setContextProperty("screenshotMode", screenshot);
    engine.loadFromModule("HxWebx", "Main");
    if (engine.rootObjects().isEmpty()) return 1;
    auto *window = qobject_cast<QQuickWindow *>(engine.rootObjects().constFirst());
    if (cli.isSet(page)) window->setProperty("page", cli.value(page));
    if (cli.isSet(size)) {
        const QStringList wh = cli.value(size).split('x');
        if (wh.size() == 2) window->resize(wh.at(0).toInt(), wh.at(1).toInt());
    }

    if (screenshot) {
        if (cli.isSet(fixtureDown))
            backend.fixtureDown(QStringLiteral("守护进程没有应答"));
        else if (cli.isSet(fixture) && !backend.loadFixture(cli.value(fixture)))
            return 2;
        raise(window);
        shot::captureAndQuit(window, cli.value(shot));
        return app.exec();
    }

    auto *tray = new TrayController(&backend, &app);
    // set once 退出 runs, and after the loop: tearing the window down must not count as closing it
    auto quitting = std::make_shared<bool>(false);
    const auto quitUi = [quitting] {
        *quitting = true;
        QCoreApplication::quit();
    };
    window->setProperty("trayAvailable", tray->available());
    QObject::connect(tray, &TrayController::showWindowRequested, window, [window] { raise(window); });
    QObject::connect(tray, &TrayController::quitRequested, &app, quitUi);
    QObject::connect(tray, &TrayController::quitDaemonRequested, window, [window] {
        raise(window);
        QMetaObject::invokeMethod(window, "confirmQuitDaemon");
    });
    QObject::connect(window, &QWindow::visibleChanged, &app, [tray, &settings, quitUi, quitting](bool visible) {
        if (visible || *quitting) return;
        switch (tray::onWindowClosed(tray->available(), settings.trayHintShown())) {
            case tray::CloseAction::Quit: return quitUi();
            case tray::CloseAction::HideFirstTime:
                tray->showMessage(
                    QStringLiteral("HX-Webx 仍在托盘运行"),
                    QStringLiteral("关窗口只是藏到托盘; 右键托盘图标「退出」关闭界面, 守护进程和服务不受影响"));
                settings.setTrayHintShown(true);
                return;
            case tray::CloseAction::Hide: return;
        }
    });
    QObject::connect(&single, &SingleInstance::messageReceived, window, [window] { raise(window); });

    backend.start();
    updater.checkOnStartup();
    // without a tray a hidden window could never come back, so --hidden only applies with one
    if (!cli.isSet(hidden) || !tray->available()) raise(window);
    if (qEnvironmentVariableIsSet("APPIMAGE")) hxui::update::confirmSwap(swapRecord);

    const int rc = app.exec();
    *quitting = true;
    delete tray;
    if (!restartPath.isEmpty()) {
        single.close();
        hxui::HxUpdater::startDetachedClean(restartPath);
    }
    return rc;
}
