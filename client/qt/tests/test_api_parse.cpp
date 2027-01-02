// /api envelope and shape parsing against fixtures in the daemon's wire format
#include <QFile>
#include <QJsonDocument>
#include <QJsonObject>
#include <QtTest>

#include "api/api_client.h"
#include "api/types.h"

using namespace api;

namespace {
QByteArray fixture(const QString &name) {
    QFile f(QStringLiteral(HXWEBX_FIXTURES "/") + name);
    if (!f.open(QIODevice::ReadOnly)) qFatal("missing fixture %s", qPrintable(name));
    return f.readAll();
}
QJsonObject data(const QString &name) {
    return parseEnvelope(200, fixture(name)).data.toObject();
}
}  // namespace

class ApiParse : public QObject {
    Q_OBJECT
private slots:
    void envelopeOk() {
        const Reply r = parseEnvelope(200, R"({"ok":true,"data":{"x":1}})");
        QVERIFY(r.ok);
        QCOMPARE(r.data.toObject().value("x").toInt(), 1);
        QVERIFY(r.error.isEmpty());
    }
    void envelopeError() {
        const Reply r = parseEnvelope(409, R"({"ok":false,"error":"服务已在运行"})");
        QVERIFY(!r.ok);
        QCOMPARE(r.status, 409);
        QCOMPARE(r.error, QStringLiteral("服务已在运行"));
    }
    void envelopeOkFalseOn200() {
        const Reply r = parseEnvelope(200, R"({"ok":false,"error":"nope"})");
        QVERIFY(!r.ok);
        QCOMPARE(r.error, QStringLiteral("nope"));
    }
    void envelopeNotJson() {
        const Reply r = parseEnvelope(502, "<html>bad gateway</html>");
        QVERIFY(!r.ok);
        QVERIFY(r.error.contains("502"));
    }
    void envelopeNoErrorText() {
        const Reply r = parseEnvelope(404, R"({"ok":false})");
        QCOMPARE(r.error, QStringLiteral("HTTP 404"));
    }
    void envelopeUnreachable() {
        const Reply r = parseEnvelope(0, {}, QStringLiteral("Connection refused"));
        QVERIFY(r.unreachable());
        QCOMPARE(r.error, QStringLiteral("Connection refused"));
    }
    void snapshot() {
        const Snapshot s = parseSnapshot(data("snapshot.json"));
        QCOMPARE(s.version, QStringLiteral("0.5.0"));
        QVERIFY(s.unitsManaged);
        QCOMPARE(s.services.size(), 6);
        QCOMPARE(s.groups.size(), 2);
        QCOMPARE(s.attention, 1);
        QCOMPARE(s.unread, 2);
        const Service &gh = s.services.at(0);
        QCOMPARE(gh.name, QStringLiteral("gh-registrar"));
        QVERIFY(gh.pinned && gh.online && gh.canStop && !gh.canStart);
        QCOMPARE(gh.health, Health::Ok);
        QCOMPARE(gh.statusText, QStringLiteral("运行中"));
        QCOMPARE(gh.url, QStringLiteral("http://localhost:28210/"));
        QCOMPARE(gh.memoryBytes, 48000000);
        QCOMPARE(gh.groups, QStringList{"dev-stack"});
        QCOMPARE(s.services.at(2).health, Health::Warn);  // failed
        QCOMPARE(s.services.at(3).health, Health::Idle);  // stopped
        QCOMPARE(s.services.at(4).health, Health::Busy);  // running, not yet healthy
        QCOMPARE(s.services.at(5).statusText, QStringLiteral("在线 (外部)"));
        QCOMPARE(s.services.at(5).startBlockedReason, QStringLiteral("没有启动命令"));
        QCOMPARE(s.groups.at(0).toVariant().value("title").toString(), QStringLiteral("开发栈"));
        QCOMPARE(s.groups.at(1).toVariant().value("title").toString(), QStringLiteral("ai"));  // no title: the name
    }
    void directUrl_data() {
        QTest::addColumn<QString>("json");
        QTest::addColumn<QString>("url");
        QTest::newRow("v4 loopback") << R"({"host":"127.0.0.1","port":80,"protocol":"http"})" << "http://localhost:80/";
        QTest::newRow("v6 loopback") << R"({"host":"::1","port":5173})" << "http://localhost:5173/";
        QTest::newRow("path") << R"({"host":"localhost","port":8080,"path":"app/"})" << "http://localhost:8080/app/";
        QTest::newRow("https lan") << R"({"host":"192.168.1.5","port":443,"protocol":"https"})"
                                   << "https://192.168.1.5:443/";
        QTest::newRow("v6 lan") << R"({"host":"fd00::5","port":81})" << "http://[fd00::5]:81/";
        QTest::newRow("no port") << R"({"host":"127.0.0.1"})" << "";
    }
    void directUrl() {
        QFETCH(QString, json);
        QFETCH(QString, url);
        QCOMPARE(api::directUrl(QJsonDocument::fromJson(json.toUtf8()).object()), url);
    }
    void appsWithoutManager() {
        bool units = false;
        const QList<App> apps = parseApps(data("apps.json"), &units);
        QVERIFY(units);
        QCOMPARE(apps.size(), 3);
        QCOMPARE(apps.at(0).health, Health::Ok);
        QCOMPARE(apps.at(1).health, Health::Idle);
        QCOMPARE(apps.at(2).health, Health::Warn);
        for (const App &a : apps) {
            QVERIFY(!a.updateAvailable);
            QVERIFY(!a.toVariant().value("canUpdate").toBool());
            QVERIFY(!a.toVariant().value("canRollback").toBool());
        }
    }
    void appsWithManager() {
        const QList<App> apps = parseApps(data("manager/apps.json"));
        QVERIFY(apps.at(0).updateAvailable);
        QCOMPARE(apps.at(0).latest, QStringLiteral("0.9.4"));
        QVERIFY(!apps.at(1).updateAvailable);  // latest == version
        QVERIFY(apps.at(1).toVariant().value("canRollback").toBool());
        // an explicit flag wins over the version comparison
        const App a = parseApp(
            QJsonDocument::fromJson(R"({"id":"x","version":"1","latest":"2","updateAvailable":false})").object());
        QVERIFY(!a.updateAvailable);
    }
    void events() {
        const QList<Event> ev = parseEvents(data("events.json"));
        QCOMPARE(ev.size(), 6);
        QCOMPARE(ev.at(0).id, 58);
        QCOMPARE(ev.at(0).level, QStringLiteral("error"));
        QCOMPARE(ev.at(0).service, QStringLiteral("hx-browser"));
        QVERIFY(ev.at(0).at > ev.at(1).at);
    }
};

QTEST_GUILESS_MAIN(ApiParse)
#include "test_api_parse.moc"
