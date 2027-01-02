// Backend's actions: each one marks its row pending, posts, toasts the outcome and refreshes what it changed
#include <QDesktopServices>
#include <QJsonArray>
#include <QProcess>
#include <QUrl>

#include "core/backend.h"

namespace {

QString verbText(const QString &verb) {
    if (verb == QLatin1String("start")) return QStringLiteral("启动");
    if (verb == QLatin1String("stop")) return QStringLiteral("停止");
    if (verb == QLatin1String("restart")) return QStringLiteral("重启");
    if (verb == QLatin1String("update")) return QStringLiteral("更新");
    if (verb == QLatin1String("rollback")) return QStringLiteral("回滚");
    return verb;
}

QString enc(const QString &s) {
    return QString::fromLatin1(QUrl::toPercentEncoding(s));
}

}  // namespace

void Backend::setPending(const QString &key, bool on) {
    if (on == m_pending.contains(key)) return;
    if (on)
        m_pending.insert(key, true);
    else
        m_pending.remove(key);
    emit pendingChanged();
}

void Backend::post(const QString &key, const QString &path, const QString &done) {
    if (m_fixture) {
        emit toast(done, false);
        return;
    }
    setPending(key, true);
    m_client.post(path, QJsonObject{}, this, [this, key, done](const api::Reply &r) {
        setPending(key, false);
        emit toast(r.ok ? done : r.error, !r.ok);
        fetchSnapshot();
        m_appsDebounce.start();
    });
}

void Backend::serviceAction(const QString &name, const QString &verb) {
    const QString base = QStringLiteral("/api/services/") + enc(name);
    const QString key = QStringLiteral("service:") + name;
    if (verb != QLatin1String("restart")) {
        post(key, base + '/' + verb, QStringLiteral("已%1 %2").arg(verbText(verb), name));
        return;
    }
    // the daemon has no restart for services: stop (409 when it was not running is fine), then start
    if (m_fixture) return post(key, base, QStringLiteral("已重启 %1").arg(name));
    setPending(key, true);
    m_client.post(base + QStringLiteral("/stop"), QJsonObject{}, this, [this, base, key, name](const api::Reply &) {
        setPending(key, false);
        post(key, base + QStringLiteral("/start"), QStringLiteral("已重启 %1").arg(name));
    });
}

void Backend::openService(const QString &name, bool viaProxy) {
    for (const auto &s : m_snapshot.services) {
        if (s.name != name) continue;
        // the service's own address is the default; /proxy goes through the daemon's loopback listener
        const QString url =
            viaProxy ? QStringLiteral("http://localhost:%1/proxy/%2/").arg(api::kDefaultPort).arg(enc(name)) : s.url;
        if (url.isEmpty() || !QDesktopServices::openUrl(QUrl(url)))
            emit toast(QStringLiteral("打不开 %1").arg(name), true);
        return;
    }
}

void Backend::groupAction(const QString &name, const QString &verb) {
    post(QStringLiteral("group:") + name, QStringLiteral("/api/groups/%1/%2").arg(enc(name), verb),
         QStringLiteral("服务组 %1 已%2").arg(name, verbText(verb)));
}

void Backend::appAction(const QString &id, const QString &verb) {
    post(QStringLiteral("app:") + id, QStringLiteral("/api/apps/%1/%2").arg(enc(id), verb),
         QStringLiteral("应用 %1 已%2").arg(id, verbText(verb)));
}

void Backend::openApp(const QString &id) {
    for (const auto &a : m_apps)
        if (a.id == id && !a.url.isEmpty()) QDesktopServices::openUrl(QUrl(a.url));
}

void Backend::requestLogs(const QString &kind, const QString &id) {
    const bool app = kind == QLatin1String("app");
    const QString title = (app ? QStringLiteral("应用 ") : QString()) + id + QStringLiteral(" 的日志");
    if (m_fixture) {
        emit logsReady(title, QStringLiteral("Jan 02 17:20:01 hx systemd[1201]: Started hx-svc-%1.service.\n"
                                             "Jan 02 17:20:02 hx %1[4242]: listening on 127.0.0.1\n")
                                  .arg(id));
        return;
    }
    const QString path = app ? QStringLiteral("/api/apps/%1/logs?lines=300").arg(enc(id))
                             : QStringLiteral("/api/services/%1/logs?tail=300").arg(enc(id));
    m_client.get(path, this, [this, title, app](const api::Reply &r) {
        if (!r.ok) return emit toast(r.error, true);
        const QJsonObject d = r.data.toObject();
        QString text;
        if (app) {
            QStringList lines;
            for (const QJsonValue &v : d.value(QStringLiteral("lines")).toArray()) lines << v.toString();
            text = lines.join('\n');
        } else {
            text = d.value(QStringLiteral("content")).toString();
        }
        emit logsReady(title, text.isEmpty() ? QStringLiteral("(没有日志)") : text);
    });
}

void Backend::startDaemon() {
    if (m_startingDaemon) return;
    m_startingDaemon = true;
    emit connectionChanged();
    auto *p = new QProcess(this);
    p->setProcessChannelMode(QProcess::MergedChannels);
    connect(p, &QProcess::finished, this, [this, p](int code, QProcess::ExitStatus st) {
        p->deleteLater();
        m_startingDaemon = false;
        const bool ok = st == QProcess::NormalExit && code == 0;
        emit toast(ok ? QStringLiteral("已启动守护进程")
                      : QStringLiteral("启动失败: %1").arg(QString::fromUtf8(p->readAll()).trimmed()),
                   !ok);
        emit connectionChanged();
        reconnect();
    });
    connect(p, &QProcess::errorOccurred, this, [this, p](QProcess::ProcessError e) {
        if (e != QProcess::FailedToStart) return;
        p->deleteLater();
        m_startingDaemon = false;
        emit toast(QStringLiteral("找不到 systemctl"), true);
        emit connectionChanged();
    });
    p->start(QStringLiteral("systemctl"), {QStringLiteral("--user"), QStringLiteral("start"),
                                           QStringLiteral("hx-webx.socket"), QStringLiteral("hx-webxd.service")});
}

void Backend::quitDaemon() {
    if (m_fixture) return;
    m_client.post(QStringLiteral("/api/daemon/quit"), QJsonObject{}, this, [this](const api::Reply &r) {
        if (r.ok) {
            m_daemonQuit = true;
            return emit toast(QStringLiteral("守护进程已退出; 被管的服务和应用照常运行"), false);
        }
        emit toast(r.status == 404 ? QStringLiteral("这个版本的守护进程还不支持退出 (POST /api/daemon/quit)") : r.error,
                   true);
    });
}
