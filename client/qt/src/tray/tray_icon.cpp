#include "tray/tray_icon.h"

#include <QPainter>

namespace tray {

namespace {
// Theme.success and Theme.warning of HX-UI's dark palette; the panel behind a tray icon is dark far more often
const QColor kOk(0x42, 0xc0, 0x70);
const QColor kAttention(0xf5, 0xae, 0x39);
const QColor kDown(0x9c, 0xa3, 0xaf);
}  // namespace

QIcon appIcon() {
    QIcon icon;
    for (int s : {16, 22, 24, 32, 48, 64, 128, 256}) icon.addFile(QStringLiteral(":/icons/hx-webx-%1.png").arg(s), QSize(s, s));
    return icon;
}

QImage renderStatus(Level level, int size, qreal dpr) {
    const int px = qRound(size * dpr);
    QImage img(px, px, QImage::Format_ARGB32_Premultiplied);
    img.fill(Qt::transparent);
    img.setDevicePixelRatio(dpr);
    QPainter p(&img);
    p.setRenderHint(QPainter::Antialiasing);
    p.setRenderHint(QPainter::SmoothPixmapTransform);
    QImage mark = appIcon().pixmap(QSize(size, size), dpr).toImage();
    if (level == Level::DaemonDown) {
        mark = mark.convertToFormat(QImage::Format_Grayscale8).convertToFormat(QImage::Format_ARGB32_Premultiplied);
        p.setOpacity(0.55);
    }
    // the mark keeps some room at the bottom right for the dot
    p.drawImage(QRectF(0, 0, size, size), mark);
    p.setOpacity(1.0);
    const qreal d = size * 0.46;
    const QRectF dot(size - d, size - d, d, d);
    const qreal ring = qMax<qreal>(1.0, size / 16.0);
    p.setPen(QPen(QColor(0x18, 0x18, 0x1b), ring));
    if (level == Level::DaemonDown) {
        p.setBrush(QColor(0x18, 0x18, 0x1b));
        p.drawEllipse(dot.adjusted(ring / 2, ring / 2, -ring / 2, -ring / 2));
        p.setPen(QPen(kDown, ring * 1.6));
        p.setBrush(Qt::NoBrush);
        p.drawEllipse(dot.adjusted(ring * 1.8, ring * 1.8, -ring * 1.8, -ring * 1.8));
    } else {
        p.setBrush(level == Level::Ok ? kOk : kAttention);
        p.drawEllipse(dot.adjusted(ring / 2, ring / 2, -ring / 2, -ring / 2));
    }
    return img;
}

QIcon statusIcon(Level level) {
    QIcon icon;
    for (int s : {16, 22, 24, 32, 48, 64})
        for (qreal dpr : {1.0, 2.0}) icon.addPixmap(QPixmap::fromImage(renderStatus(level, s, dpr)));
    return icon;
}

}  // namespace tray
