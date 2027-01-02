// SSE framing as /api/stream writes it: a retry line and a comment first, event + data pairs, comment heartbeats
#include <QtTest>

#include "api/sse_parser.h"

using api::SseEvent;
using api::SseParser;

class SseParserTest : public QObject {
    Q_OBJECT
private slots:
    void daemonPreamble() {
        SseParser p;
        QVERIFY(p.feed("retry: 3000\n: connected\n\n").isEmpty());
        QVERIFY(p.feed(": ping\n\n").isEmpty());
    }
    void opsAndSnapshot() {
        SseParser p;
        const auto ev = p.feed("event: ops\ndata: {\"id\":1}\n\nevent: snapshot\ndata: {\"etag\":\"\\\"abc\\\"\"}\n\n");
        QCOMPARE(ev.size(), 2);
        QCOMPARE(ev.at(0).event, QByteArray("ops"));
        QCOMPARE(ev.at(0).data, QByteArray("{\"id\":1}"));
        QCOMPARE(ev.at(1).event, QByteArray("snapshot"));
    }
    void splitAnywhere() {
        const QByteArray all = "event: ops\r\ndata: {\"message\":\"中文\"}\r\n\r\n";
        for (int cut = 1; cut < all.size(); ++cut) {
            SseParser p;
            auto ev = p.feed(all.left(cut));
            ev += p.feed(all.mid(cut));
            QCOMPARE(ev.size(), 1);
            QCOMPARE(QString::fromUtf8(ev.at(0).data), QStringLiteral("{\"message\":\"中文\"}"));
        }
    }
    void multiLineData() {
        SseParser p;
        const auto ev = p.feed("data: a\ndata: b\n\n");
        QCOMPARE(ev.size(), 1);
        QCOMPARE(ev.at(0).event, QByteArray("message"));
        QCOMPARE(ev.at(0).data, QByteArray("a\nb"));
    }
    void eventWithoutDataIsDropped() {
        SseParser p;
        QVERIFY(p.feed("event: ops\n\n").isEmpty());
        // and its name does not leak into the next one
        QCOMPARE(p.feed("data: x\n\n").at(0).event, QByteArray("message"));
    }
    void resetDropsPartial() {
        SseParser p;
        p.feed("event: ops\ndata: half");
        p.reset();
        QCOMPARE(p.pending(), 0);
        QCOMPARE(p.feed("data: y\n\n").at(0).data, QByteArray("y"));
    }
};

QTEST_GUILESS_MAIN(SseParserTest)
#include "test_sse_parser.moc"
