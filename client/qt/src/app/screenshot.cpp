#include "app/screenshot.h"

#include <QCoreApplication>
#include <QDir>
#include <QFileInfo>
#include <QImage>
#include <QQuickWindow>
#include <QTimer>

namespace shot {

void captureAndQuit(QQuickWindow *window, const QString &path, int delayMs) {
    QTimer::singleShot(delayMs, window, [window, path] {
        const QImage img = window->grabWindow();
        QDir().mkpath(QFileInfo(path).absolutePath());
        const bool ok = !img.isNull() && img.save(path);
        if (ok)
            qInfo("[screenshot] %s %dx%d", qPrintable(path), img.width(), img.height());
        else
            qWarning("[screenshot] failed: %s", qPrintable(path));
        QCoreApplication::exit(ok ? 0 : 1);
    });
}

}  // namespace shot
