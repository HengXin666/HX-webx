#include "api/types.h"

#include <QJsonArray>
#include <QUrl>

namespace api {

QString healthName(Health h) {
    switch (h) {
        case Health::Ok: return QStringLiteral("ok");
        case Health::Busy: return QStringLiteral("busy");
        case Health::Warn: return QStringLiteral("warn");
        case Health::Idle: return QStringLiteral("idle");
        case Health::Down: return QStringLiteral("down");
    }
    return QStringLiteral("down");
}

namespace {

QStringList strings(const QJsonValue &v) {
    QStringList out;
    for (const QJsonValue &x : v.toArray()) out << x.toString();
    return out;
}

bool isLoopback(const QString &host) {
    const QString h = host.toLower();
    return h.isEmpty() || h == QLatin1String("localhost") || h == QLatin1String("127.0.0.1") ||
           h == QLatin1String("::1") || h == QLatin1String("[::1]") || h == QLatin1String("0.0.0.0");
}

}  // namespace

QString directUrl(const QJsonObject &svc) {
    const int port = svc.value(QStringLiteral("port")).toInt();
    if (port <= 0) return {};
    QString scheme = svc.value(QStringLiteral("protocol")).toString();
    if (scheme != QLatin1String("https")) scheme = QStringLiteral("http");
    QString host = svc.value(QStringLiteral("host")).toString();
    if (isLoopback(host))
        host = QStringLiteral("localhost");
    else if (host.contains(':') && !host.startsWith('['))
        host = '[' + host + ']';
    QString path = svc.value(QStringLiteral("path")).toString();
    if (!path.isEmpty() && !path.startsWith('/')) path.prepend('/');
    return QStringLiteral("%1://%2:%3%4").arg(scheme, host).arg(port).arg(path.isEmpty() ? QStringLiteral("/") : path);
}

Service parseService(const QJsonObject &o) {
    Service s;
    const QJsonObject run = o.value(QStringLiteral("run")).toObject();
    s.name = o.value(QStringLiteral("name")).toString();
    s.description = o.value(QStringLiteral("description")).toString();
    s.port = o.value(QStringLiteral("port")).toInt();
    s.online = o.value(QStringLiteral("online")).toBool();
    s.pinned = o.value(QStringLiteral("pinned")).toBool();
    s.groups = strings(o.value(QStringLiteral("groups")));
    s.url = directUrl(o);
    s.state = run.value(QStringLiteral("state")).toString(QStringLiteral("unmanaged"));
    s.managed = run.value(QStringLiteral("managed")).toBool();
    s.canStart = run.value(QStringLiteral("canStart")).toBool();
    s.canStop = run.value(QStringLiteral("canStop")).toBool();
    s.startBlockedReason = run.value(QStringLiteral("startBlockedReason")).toString();
    s.stopBlockedReason = run.value(QStringLiteral("stopBlockedReason")).toString();
    s.unit = run.value(QStringLiteral("unit")).toString();
    if (run.contains(QStringLiteral("memoryBytes")))
        s.memoryBytes = qint64(run.value(QStringLiteral("memoryBytes")).toDouble());
    if (s.state == QLatin1String("failed")) {
        s.health = Health::Warn;
        s.statusText = QStringLiteral("失败");
    } else if (s.state == QLatin1String("degraded")) {
        s.health = Health::Warn;
        s.statusText = QStringLiteral("降级");
    } else if (s.online) {
        s.health = Health::Ok;
        s.statusText = s.state == QLatin1String("running") ? QStringLiteral("运行中") : QStringLiteral("在线 (外部)");
    } else if (s.state == QLatin1String("running")) {
        s.health = Health::Busy;
        s.statusText = QStringLiteral("启动中");
    } else if (s.state == QLatin1String("stopped")) {
        s.health = Health::Idle;
        s.statusText = QStringLiteral("已停止");
    } else {
        s.health = Health::Down;
        s.statusText = QStringLiteral("离线");
    }
    return s;
}

QVariantMap Service::toVariant() const {
    return {{"name", name},
            {"description", description},
            {"port", port},
            {"url", url},
            {"online", online},
            {"pinned", pinned},
            {"managed", managed},
            {"state", state},
            {"statusText", statusText},
            {"health", healthName(health)},
            {"canStart", canStart},
            {"canStop", canStop},
            {"startBlockedReason", startBlockedReason},
            {"stopBlockedReason", stopBlockedReason},
            {"groups", groups},
            {"unit", unit},
            {"memoryBytes", memoryBytes}};
}

Group parseGroup(const QJsonObject &o) {
    Group g;
    g.name = o.value(QStringLiteral("name")).toString();
    g.title = o.value(QStringLiteral("title")).toString();
    g.members = strings(o.value(QStringLiteral("members")));
    g.total = o.value(QStringLiteral("total")).toInt(int(g.members.size()));
    g.onlineCount = o.value(QStringLiteral("onlineCount")).toInt();
    g.runningCount = o.value(QStringLiteral("runningCount")).toInt();
    g.healthy = o.value(QStringLiteral("healthy")).toBool();
    g.empty = o.value(QStringLiteral("empty")).toBool(g.total == 0);
    return g;
}

QVariantMap Group::toVariant() const {
    return {{"name", name},
            {"title", title.isEmpty() ? name : title},
            {"members", members},
            {"total", total},
            {"onlineCount", onlineCount},
            {"runningCount", runningCount},
            {"healthy", healthy},
            {"empty", empty}};
}

App parseApp(const QJsonObject &o) {
    App a;
    const QJsonObject st = o.value(QStringLiteral("status")).toObject();
    a.id = o.value(QStringLiteral("id")).toString();
    a.title = o.value(QStringLiteral("title")).toString(a.id);
    a.kind = o.value(QStringLiteral("kind")).toString();
    a.pinned = o.value(QStringLiteral("pinned")).toBool();
    a.url = o.value(QStringLiteral("url")).toString();
    a.running = o.value(QStringLiteral("running")).toBool();
    a.active = st.value(QStringLiteral("active")).toString();
    a.sub = st.value(QStringLiteral("sub")).toString();
    // the app manager's fields, present once the daemon publishes them (PR 5); absent means no update actions
    a.version = o.value(QStringLiteral("version")).toString();
    a.latest = o.value(QStringLiteral("latest")).toString();
    a.previous = o.value(QStringLiteral("previous")).toString();
    const QJsonValue ua = o.value(QStringLiteral("updateAvailable"));
    a.updateAvailable = ua.isBool() ? ua.toBool() : (!a.latest.isEmpty() && a.latest != a.version);
    if (a.active == QLatin1String("failed")) {
        a.health = Health::Warn;
        a.statusText = QStringLiteral("失败");
    } else if (a.active == QLatin1String("activating") || a.active == QLatin1String("deactivating")) {
        a.health = Health::Busy;
        a.statusText = a.active == QLatin1String("activating") ? QStringLiteral("启动中") : QStringLiteral("停止中");
    } else if (a.running) {
        a.health = Health::Ok;
        a.statusText = QStringLiteral("运行中");
    } else {
        a.health = Health::Idle;
        a.statusText = QStringLiteral("未运行");
    }
    return a;
}

QVariantMap App::toVariant() const {
    return {{"id", id},
            {"title", title},
            {"kind", kind},
            {"pinned", pinned},
            {"running", running},
            {"active", active},
            {"statusText", statusText},
            {"health", healthName(health)},
            {"url", url},
            {"version", version},
            {"latest", latest},
            {"previous", previous},
            {"updateAvailable", updateAvailable},
            {"canUpdate", !latest.isEmpty()},
            {"canRollback", !previous.isEmpty()}};
}

Event parseEvent(const QJsonObject &o) {
    Event e;
    e.id = qint64(o.value(QStringLiteral("id")).toDouble());
    e.at = qint64(o.value(QStringLiteral("at")).toDouble());
    e.level = o.value(QStringLiteral("level")).toString(QStringLiteral("info"));
    e.type = o.value(QStringLiteral("type")).toString();
    e.service = o.value(QStringLiteral("service")).toString();
    e.group = o.value(QStringLiteral("group")).toString();
    e.message = o.value(QStringLiteral("message")).toString();
    return e;
}

QVariantMap Event::toVariant() const {
    return {{"id", id},           {"at", at},       {"level", level},    {"type", type},
            {"service", service}, {"group", group}, {"message", message}};
}

Snapshot parseSnapshot(const QJsonObject &data) {
    Snapshot s;
    const QJsonObject server = data.value(QStringLiteral("server")).toObject();
    s.version = server.value(QStringLiteral("version")).toString();
    s.execMode = server.value(QStringLiteral("execMode")).toString();
    s.execDetail = server.value(QStringLiteral("execDetail")).toString();
    s.startedAt = qint64(server.value(QStringLiteral("startedAt")).toDouble());
    s.unitsManaged = s.execMode == QLatin1String("systemd-unit");
    s.attention = data.value(QStringLiteral("attention")).toObject().value(QStringLiteral("total")).toInt();
    s.unread = data.value(QStringLiteral("notifications")).toObject().value(QStringLiteral("unread")).toInt();
    for (const QJsonValue &v : data.value(QStringLiteral("services")).toArray())
        s.services << parseService(v.toObject());
    for (const QJsonValue &v : data.value(QStringLiteral("groups")).toArray()) s.groups << parseGroup(v.toObject());
    return s;
}

QList<App> parseApps(const QJsonObject &data, bool *unitsManaged) {
    QList<App> out;
    for (const QJsonValue &v : data.value(QStringLiteral("apps")).toArray()) out << parseApp(v.toObject());
    if (unitsManaged) *unitsManaged = data.value(QStringLiteral("units")).toBool();
    return out;
}

QList<Event> parseEvents(const QJsonObject &data) {
    QList<Event> out;
    for (const QJsonValue &v : data.value(QStringLiteral("events")).toArray()) out << parseEvent(v.toObject());
    return out;
}

}  // namespace api
