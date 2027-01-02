#include "core/app_settings.h"

#include "core/autostart.h"

AppSettings::AppSettings(QObject *parent) : QObject(parent) {}

AppSettings::AppSettings(const QString &file, QObject *parent) : QObject(parent), m_s(file, QSettings::IniFormat) {}

QString AppSettings::theme() const {
    if (!m_themeOverride.isEmpty()) return m_themeOverride;
    return m_s.value(QStringLiteral("ui/theme"), QStringLiteral("system")).toString();
}

void AppSettings::setTheme(const QString &t) {
    m_themeOverride.clear();
    if (t == theme()) return;
    m_s.setValue(QStringLiteral("ui/theme"), t);
    emit changed();
}

void AppSettings::overrideTheme(const QString &t) {
    m_themeOverride = t;
    emit changed();
}

bool AppSettings::autostart() const {
    return autostart::enabled();
}

void AppSettings::setAutostart(bool on) {
    QString err;
    if (!autostart::setEnabled(on, &err)) emit error(err);
    m_s.setValue(QStringLiteral("autostart/decided"), true);
    emit changed();
}

bool AppSettings::applyAutostartDefault() {
    if (m_s.value(QStringLiteral("autostart/decided")).toBool()) return false;
    QString err;
    if (!autostart::setEnabled(true, &err)) {
        emit error(err);
        return false;
    }
    m_s.setValue(QStringLiteral("autostart/decided"), true);
    emit changed();
    return true;
}

bool AppSettings::trayHintShown() const {
    return m_s.value(QStringLiteral("ui/trayHintShown")).toBool();
}

void AppSettings::setTrayHintShown(bool shown) {
    m_s.setValue(QStringLiteral("ui/trayHintShown"), shown);
}
