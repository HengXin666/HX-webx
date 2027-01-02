#include "tray/tray_controller.h"

#include <QMenu>
#include <QSystemTrayIcon>
#include <QTimer>

#include "core/backend.h"
#include "tray/tray_icon.h"

TrayController::TrayController(Backend *backend, QObject *parent) : QObject(parent), m_backend(backend) {
    m_tray = new QSystemTrayIcon(this);
    m_menu = new QMenu();
    m_tray->setContextMenu(m_menu);
    connect(m_tray, &QSystemTrayIcon::activated, this, [this](QSystemTrayIcon::ActivationReason r) {
        if (r == QSystemTrayIcon::Trigger || r == QSystemTrayIcon::DoubleClick) emit showWindowRequested();
    });
    connect(backend, &Backend::trayChanged, this, &TrayController::sync);
    connect(backend, &Backend::dataChanged, this, &TrayController::rebuild);
    connect(backend, &Backend::appsChanged, this, &TrayController::rebuild);
    connect(backend, &Backend::connectionChanged, this, &TrayController::rebuild);
    // rebuilt only while closed, so entries never move under the cursor; catch up once it closes
    connect(m_menu, &QMenu::aboutToHide, this, [this] { QTimer::singleShot(0, this, &TrayController::rebuild); });
    sync();
    rebuild();
    m_tray->show();
}

TrayController::~TrayController() {
    delete m_menu;
}

bool TrayController::available() const {
    return QSystemTrayIcon::isSystemTrayAvailable();
}

void TrayController::showMessage(const QString &title, const QString &text) {
    m_tray->showMessage(title, text, QSystemTrayIcon::Information, 8000);
}

void TrayController::sync() {
    const tray::State &s = m_backend->trayState();
    if (int(s.level) != m_level) {
        m_level = int(s.level);
        m_tray->setIcon(tray::statusIcon(s.level));
    }
    if (m_tray->toolTip() != s.tooltip) m_tray->setToolTip(s.tooltip);
    rebuild();
}

void TrayController::rebuild() {
    if (m_menu->isVisible()) return;
    const bool live = m_backend->connected();
    const tray::State &st = m_backend->trayState();
    QString sig = QString::number(int(st.level)) + QString::number(st.down.size()) + QString::number(st.running);
    if (live) {
        for (const auto &s : m_backend->serviceList())
            if (s.pinned)
                sig += s.name + s.statusText + QString::number(s.canStart) + QString::number(s.canStop) + '\x1f';
        for (const auto &a : m_backend->appList())
            if (a.pinned) sig += a.id + a.statusText + '\x1e';
    }
    if (sig == m_signature) return;
    m_signature = sig;
    m_menu->clear();

    QString head;
    if (!live)
        head = QStringLiteral("守护进程未运行");
    else if (st.down.isEmpty())
        head = QStringLiteral("一切正常 · %1 个在运行").arg(st.running);
    else
        head = QStringLiteral("%1 项需要处理 · %2 个在运行").arg(st.down.size()).arg(st.running);
    m_menu->addAction(tray::statusIcon(st.level), head)->setEnabled(false);
    if (!live) m_menu->addAction(QStringLiteral("启动守护进程"), m_backend, &Backend::startDaemon);

    if (live) {
        bool any = false;
        for (const auto &s : m_backend->serviceList()) {
            if (!s.pinned) continue;
            if (!any) m_menu->addSection(QStringLiteral("固定的服务"));
            any = true;
            QMenu *sub = m_menu->addMenu(QStringLiteral("%1 · %2").arg(s.name, s.statusText));
            const QString name = s.name;
            QAction *open =
                sub->addAction(QStringLiteral("在浏览器打开"), this, [this, name] { m_backend->openService(name); });
            open->setEnabled(s.online);
            sub->addAction(QStringLiteral("启动"), this,
                           [this, name] { m_backend->serviceAction(name, QStringLiteral("start")); })
                ->setEnabled(s.canStart);
            sub->addAction(QStringLiteral("停止"), this,
                           [this, name] { m_backend->serviceAction(name, QStringLiteral("stop")); })
                ->setEnabled(s.canStop);
        }
        any = false;
        for (const auto &a : m_backend->appList()) {
            if (!a.pinned) continue;
            if (!any) m_menu->addSection(QStringLiteral("固定的应用"));
            any = true;
            QMenu *sub = m_menu->addMenu(QStringLiteral("%1 · %2").arg(a.title, a.statusText));
            const QString id = a.id;
            sub->addAction(QStringLiteral("启动"), this,
                           [this, id] { m_backend->appAction(id, QStringLiteral("start")); })
                ->setEnabled(!a.running);
            sub->addAction(QStringLiteral("停止"), this,
                           [this, id] { m_backend->appAction(id, QStringLiteral("stop")); })
                ->setEnabled(a.running);
        }
    }
    m_menu->addSeparator();
    m_menu->addAction(QStringLiteral("打开主窗口"), this, &TrayController::showWindowRequested);
    m_menu->addAction(QStringLiteral("退出"), this, &TrayController::quitRequested);
    m_menu->addAction(QStringLiteral("退出守护进程…"), this, &TrayController::quitDaemonRequested)->setEnabled(live);
}

QStringList TrayController::menuText() const {
    QStringList out;
    const auto walk = [&out](const QMenu *m, const QString &indent, const auto &self) -> void {
        for (const QAction *a : m->actions()) {
            if (a->isSeparator())
                out << indent + (a->text().isEmpty() ? QStringLiteral("---") : "--- " + a->text());
            else
                out << indent + a->text() + (a->isEnabled() ? QString() : QStringLiteral(" (不可用)"));
            if (a->menu()) self(a->menu(), indent + QStringLiteral("  "), self);
        }
    };
    walk(m_menu, QString(), walk);
    return out;
}
