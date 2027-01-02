// The client's own preferences in $XDG_CONFIG_HOME/HX/hx-webx-client.conf: theme, login autostart, the one-time tray
// hint
#pragma once
#include <QObject>
#include <QSettings>

class AppSettings : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString theme READ theme WRITE setTheme NOTIFY changed)
    Q_PROPERTY(bool autostart READ autostart WRITE setAutostart NOTIFY changed)
public:
    explicit AppSettings(QObject *parent = nullptr);
    // a settings file at this path instead of the default one (tests)
    AppSettings(const QString &file, QObject *parent);

    QString theme() const;
    void setTheme(const QString &t);
    // --theme for this session only, never saved
    void overrideTheme(const QString &t);

    bool autostart() const;
    void setAutostart(bool on);
    // First run: turn login autostart on and remember that it was decided; the user's later choice always wins
    // Returns true when it turned it on
    bool applyAutostartDefault();

    bool trayHintShown() const;
    void setTrayHintShown(bool shown);

    QSettings *store() { return &m_s; }

signals:
    void changed();
    void error(const QString &message);

private:
    QSettings m_s;
    QString m_themeOverride;
};
