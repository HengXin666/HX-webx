// Backend against a fake hx-webxd on a Unix socket: token, snapshot, apps, events, the stream, actions, reconnect
#include <QFile>
#include <QLocalServer>
#include <QLocalSocket>
#include <QSignalSpy>
#include <QTemporaryDir>
#include <QtTest>

#include "core/backend.h"

namespace {

QByteArray fixture(const QString &name) {
    QFile f(QStringLiteral(HXWEBX_FIXTURES "/") + name);
    return f.open(QIODevice::ReadOnly) ? f.readAll() : QByteArray();
}

// Just enough HTTP/1.1 for QNetworkAccessManager: keep-alive JSON answers, one long-lived SSE answer
class FakeDaemon : public QObject {
public:
    QStringList requests;
    QList<QByteArray> auths;
    QList<QPointer<QLocalSocket>> streams;
    QLocalServer server;

    bool listen(const QString &path) {
        QLocalServer::removeServer(path);
        if (!server.listen(path)) return false;
        connect(&server, &QLocalServer::newConnection, this, [this] {
            while (QLocalSocket *c = server.nextPendingConnection()) {
                connect(c, &QLocalSocket::readyRead, this, [this, c] { serve(c); });
                connect(c, &QLocalSocket::disconnected, c, &QObject::deleteLater);
            }
        });
        return true;
    }
    void stop() {
        for (auto &s : streams)
            if (s) s->disconnectFromServer();
        streams.clear();
        server.close();
    }
    void push(const QByteArray &event, const QByteArray &data) {
        for (auto &s : streams)
            if (s) s->write("event: " + event + "\ndata: " + data + "\n\n");
    }

private:
    QHash<QLocalSocket *, QByteArray> buf;
    void serve(QLocalSocket *c) {
        QByteArray &b = buf[c];
        b += c->readAll();
        for (;;) {
            const qsizetype end = b.indexOf("\r\n\r\n");
            if (end < 0) return;
            const QByteArray head = b.left(end);
            qsizetype len = 0;
            QByteArray auth;
            for (const QByteArray &line : head.split('\n')) {
                const QByteArray l = line.trimmed();
                if (l.toLower().startsWith("content-length:")) len = l.mid(15).trimmed().toLongLong();
                if (l.toLower().startsWith("authorization:")) auth = l.mid(14).trimmed();
            }
            if (b.size() < end + 4 + len) return;
            b.remove(0, end + 4 + len);
            const QList<QByteArray> rl = head.left(head.indexOf('\r')).split(' ');
            const QString req = QString::fromLatin1(rl.value(0) + ' ' + rl.value(1));
            requests << req;
            auths << auth;
            answer(c, req, auth);
        }
    }
    void reply(QLocalSocket *c, int status, const QByteArray &body) {
        c->write("HTTP/1.1 " + QByteArray::number(status) + " X\r\nContent-Type: application/json\r\nContent-Length: " +
                 QByteArray::number(body.size()) + "\r\n\r\n" + body);
    }
    void answer(QLocalSocket *c, const QString &req, const QByteArray &auth) {
        if (auth != "Bearer hxd_test") return reply(c, 401, "{\"ok\":false,\"error\":\"需要登录\"}");
        if (req == "GET /api/snapshot") return reply(c, 200, fixture("snapshot.json"));
        if (req == "GET /api/apps") return reply(c, 200, fixture("apps.json"));
        if (req.startsWith("GET /api/ops/events")) return reply(c, 200, fixture("events.json"));
        if (req == "GET /api/stream") {
            c->write(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: "
                "close\r\n\r\n"
                "retry: 3000\n: connected\n\n");
            streams << c;
            return;
        }
        if (req == "POST /api/daemon/quit")
            return reply(c, 404, "{\"ok\":false,\"error\":\"未找到: POST /api/daemon/quit\"}");
        if (req.startsWith("POST /api/services/")) return reply(c, 200, "{\"ok\":true,\"data\":{}}");
        reply(c, 404, "{\"ok\":false,\"error\":\"未找到\"}");
    }
};

}  // namespace

class BackendLive : public QObject {
    Q_OBJECT
    QTemporaryDir dir;
    QString sock;

private slots:
    void initTestCase() {
        QVERIFY(dir.isValid());
        QDir(dir.path()).mkpath("hx-webx");
        QFile t(dir.filePath("hx-webx/token"));
        QVERIFY(t.open(QIODevice::WriteOnly));
        t.write("hxd_test\n");
        t.close();
        sock = dir.filePath("hx-webx/hx-webxd.sock");
        qputenv("XDG_RUNTIME_DIR", dir.path().toUtf8());
        qputenv("XDG_CONFIG_HOME", dir.filePath("cfg").toUtf8());
        qputenv("HOME", dir.path().toUtf8());
        qputenv("HX_WEBX_SOCKET", sock.toUtf8());
    }

    void connectsFollowsAndActs() {
        FakeDaemon d;
        QVERIFY(d.listen(sock));
        Backend b;
        b.start();
        QTRY_VERIFY_WITH_TIMEOUT(b.connected(), 5000);
        QCOMPARE(b.endpointLabel(), "unix:" + sock);
        QCOMPARE(b.services().size(), 6);
        QTRY_COMPARE_WITH_TIMEOUT(b.apps().size(), 3, 3000);
        QTRY_COMPARE_WITH_TIMEOUT(b.events().size(), 6, 3000);
        QTRY_COMPARE_WITH_TIMEOUT(d.streams.size(), 1, 3000);
        QCOMPARE(b.trayLevel(), QStringLiteral("attention"));  // hx-browser failed and pinned
        for (const QByteArray &a : d.auths) QCOMPARE(a, QByteArray("Bearer hxd_test"));

        d.push("ops",
               "{\"id\":99,\"at\":1767345700000,\"level\":\"info\",\"type\":\"service.started\",\"message\":\"ok\","
               "\"service\":\"x\"}");
        QTRY_COMPARE_WITH_TIMEOUT(b.events().size(), 7, 3000);
        QCOMPARE(b.events().first().toMap().value("id").toLongLong(), 99);
        const int snaps = d.requests.count("GET /api/snapshot");
        d.push("snapshot", "{\"etag\":\"\\\"x\\\"\"}");
        QTRY_VERIFY_WITH_TIMEOUT(d.requests.count("GET /api/snapshot") > snaps, 3000);

        QSignalSpy toasts(&b, &Backend::toast);
        b.serviceAction("jungle-web", "restart");
        QTRY_VERIFY_WITH_TIMEOUT(d.requests.contains("POST /api/services/jungle-web/start"), 3000);
        const int stop = d.requests.indexOf("POST /api/services/jungle-web/stop");
        QVERIFY(stop >= 0 && stop < d.requests.indexOf("POST /api/services/jungle-web/start"));
        QTRY_VERIFY_WITH_TIMEOUT(!toasts.isEmpty(), 3000);
        QCOMPARE(toasts.last().at(0).toString(), QStringLiteral("已重启 jungle-web"));
        QVERIFY(b.pending().isEmpty());

        toasts.clear();
        b.quitDaemon();
        QTRY_VERIFY_WITH_TIMEOUT(!toasts.isEmpty(), 3000);
        QVERIFY(toasts.last().at(1).toBool());
        QVERIFY(toasts.last().at(0).toString().contains("/api/daemon/quit"));
        QVERIFY(b.connected());  // a daemon that cannot quit stays connected

        // the daemon goes away: not connected, then back by itself once it answers again
        d.stop();
        QTRY_VERIFY_WITH_TIMEOUT(!b.connected(), 5000);
        QCOMPARE(b.trayLevel(), QStringLiteral("down"));
        FakeDaemon again;
        QVERIFY(again.listen(sock));
        QTRY_VERIFY_WITH_TIMEOUT(b.connected(), 10000);
    }

    void wrongTokenIsDown() {
        FakeDaemon d;
        QVERIFY(d.listen(sock));
        QFile t(dir.filePath("hx-webx/token"));
        QVERIFY(t.open(QIODevice::WriteOnly));
        t.write("hxd_stale\n");
        t.close();
        Backend b;
        b.start();
        QTRY_COMPARE_WITH_TIMEOUT(b.state(), QStringLiteral("down"), 5000);
        QVERIFY(b.error().contains(QStringLiteral("认证失败")));
        // re-read once on 401 before giving up
        QCOMPARE(d.requests.count("GET /api/snapshot"), 2);
    }
};

QTEST_GUILESS_MAIN(BackendLive)
#include "test_backend_live.moc"
