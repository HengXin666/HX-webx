// Endpoint order and token files; every path lives in a temporary directory
#include <QTemporaryDir>
#include <QtTest>

#include "api/endpoint.h"

using namespace api;

class EndpointTest : public QObject {
    Q_OBJECT
private slots:
    void socketsFirstThenTcp() {
        EndpointEnv env;
        env.runtimeDir = "/run/user/1000";
        env.configDir = "/cfg";
        const auto eps = resolveEndpoints(env, [](const QString &) { return true; });
        QCOMPARE(eps.size(), 3);
        QCOMPARE(eps.at(0).socketPath, QStringLiteral("/run/user/1000/hx-webx/hx-webxd.sock"));
        QCOMPARE(eps.at(0).tokenFile, QStringLiteral("/run/user/1000/hx-webx/token"));
        QCOMPARE(eps.at(0).label, QStringLiteral("unix:/run/user/1000/hx-webx/hx-webxd.sock"));
        QCOMPARE(eps.at(1).socketPath, QStringLiteral("/run/user/1000/hx-webxd.sock"));
        QVERIFY(!eps.at(2).isSocket());
        QCOMPARE(eps.at(2).baseUrl, QUrl("http://127.0.0.1:36100"));
        QCOMPARE(eps.at(2).tokenFile, QStringLiteral("/cfg/hx-webx/agent-token"));
    }
    void missingSocketsSkipped() {
        EndpointEnv env;
        env.runtimeDir = "/run/user/1000";
        env.configDir = "/cfg";
        const auto eps = resolveEndpoints(
            env, [](const QString &p) { return p.endsWith("/hx-webxd.sock") && !p.contains("/hx-webx/"); });
        QCOMPARE(eps.size(), 2);
        QCOMPARE(eps.at(0).socketPath, QStringLiteral("/run/user/1000/hx-webxd.sock"));
    }
    void noRuntimeDir() {
        EndpointEnv env;
        env.configDir = "/cfg";
        const auto eps = resolveEndpoints(env, [](const QString &) { return true; });
        QCOMPARE(eps.size(), 1);
        QVERIFY(!eps.at(0).isSocket());
    }
    void explicitOverrides() {
        EndpointEnv env;
        env.runtimeDir = "/run/user/1000";
        env.configDir = "/cfg";
        env.url = "http://127.0.0.1:4000";
        auto eps = resolveEndpoints(env, [](const QString &) { return true; });
        QCOMPARE(eps.size(), 1);
        QCOMPARE(eps.at(0).baseUrl, QUrl("http://127.0.0.1:4000"));
        QCOMPARE(eps.at(0).tokenFile, QStringLiteral("/cfg/hx-webx/agent-token"));
        env.socket = "/tmp/x.sock";
        env.tokenFile = "/tmp/t";
        eps = resolveEndpoints(env, [](const QString &) { return false; });
        QCOMPARE(eps.size(), 1);
        QCOMPARE(eps.at(0).socketPath, QStringLiteral("/tmp/x.sock"));
        QCOMPARE(eps.at(0).tokenFile, QStringLiteral("/tmp/t"));
    }
    void readTokenTrims() {
        QTemporaryDir d;
        QVERIFY(d.isValid());
        QFile f(d.filePath("token"));
        QVERIFY(f.open(QIODevice::WriteOnly));
        f.write("hxd_abc\n");
        f.close();
        QCOMPARE(readToken(d.filePath("token")), QStringLiteral("hxd_abc"));
        QVERIFY(readToken(d.filePath("missing")).isEmpty());
        QVERIFY(readToken(QString()).isEmpty());
    }
};

QTEST_GUILESS_MAIN(EndpointTest)
#include "test_endpoint.moc"
