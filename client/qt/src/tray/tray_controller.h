// System tray: status icon and tooltip, pinned services and apps with start / stop, open window, 退出 (the UI only)
// and 退出守护进程 (confirmed in the window)
#pragma once
#include <QObject>
#include <QPointer>

class QAction;
class QMenu;
class QSystemTrayIcon;
class Backend;

class TrayController : public QObject {
    Q_OBJECT
public:
    explicit TrayController(Backend *backend, QObject *parent = nullptr);
    ~TrayController() override;
    bool available() const;
    void showMessage(const QString &title, const QString &text);
    // the menu's entries as shown, for the screenshot and tests: one line per action, submenus indented
    QStringList menuText() const;

signals:
    void showWindowRequested();
    void quitRequested();
    void quitDaemonRequested();

private:
    void sync();
    void rebuild();
    Backend *m_backend;
    QSystemTrayIcon *m_tray = nullptr;
    QMenu *m_menu = nullptr;
    QString m_signature;
    int m_level = -1;
};
