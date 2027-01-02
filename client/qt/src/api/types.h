// hx-webxd's /api shapes, parsed into what the window and the tray need; toVariant() is what QML reads
#pragma once
#include <QJsonObject>
#include <QList>
#include <QString>
#include <QStringList>
#include <QVariantMap>

namespace api {

// What a row shows: ok (up), busy (starting), warn (failed, degraded), idle (stopped on purpose), down (offline)
enum class Health { Ok, Busy, Warn, Idle, Down };
QString healthName(Health h);

struct Service {
    QString name, description, state, statusText, url, startBlockedReason, stopBlockedReason, unit;
    int port = 0;
    bool online = false, pinned = false, managed = false, canStart = false, canStop = false;
    Health health = Health::Down;
    QStringList groups;
    qint64 memoryBytes = -1;
    QVariantMap toVariant() const;
};

struct Group {
    QString name, title;
    QStringList members;
    int total = 0, onlineCount = 0, runningCount = 0;
    bool healthy = false, empty = true;
    QVariantMap toVariant() const;
};

struct App {
    QString id, title, kind, active, sub, statusText, url, version, latest, previous;
    bool pinned = false, running = false, updateAvailable = false;
    Health health = Health::Idle;
    QVariantMap toVariant() const;
};

struct Event {
    qint64 id = 0, at = 0;
    QString level, type, service, group, message;
    QVariantMap toVariant() const;
};

struct Snapshot {
    QString version, execMode, execDetail;
    qint64 startedAt = 0;
    bool unitsManaged = false;
    int attention = 0, unread = 0;
    QList<Service> services;
    QList<Group> groups;
};

// The service's own address; a loopback host becomes localhost so the browser tries both stacks
QString directUrl(const QJsonObject &svc);

Service parseService(const QJsonObject &o);
Group parseGroup(const QJsonObject &o);
App parseApp(const QJsonObject &o);
Event parseEvent(const QJsonObject &o);
// data of GET /api/snapshot
Snapshot parseSnapshot(const QJsonObject &data);
// data of GET /api/apps: { apps: [...], units }
QList<App> parseApps(const QJsonObject &data, bool *unitsManaged = nullptr);
// data of GET /api/ops/events: { events: [...] }, newest first
QList<Event> parseEvents(const QJsonObject &data);

}  // namespace api
