// GET /api/stream as a long-lived request: "ops" per new event, "snapshot" with the new ETag; reconnecting is the
// caller's (core/backend.h)
#pragma once
#include <QByteArray>
#include <QObject>
#include <QPointer>

#include "api/sse_parser.h"

class QNetworkReply;

namespace api {

class ApiClient;

class EventStream : public QObject {
    Q_OBJECT
public:
    explicit EventStream(ApiClient *client, QObject *parent = nullptr);
    ~EventStream() override;
    void open();
    void close();
    bool isOpen() const { return !m_reply.isNull(); }

signals:
    void opened();
    void event(const QByteArray &name, const QByteArray &data);
    // the stream ended or failed; status 0 when nothing answered
    void closed(int status, const QString &error);

private:
    ApiClient *m_client;
    QPointer<QNetworkReply> m_reply;
    SseParser m_parser;
    bool m_announced = false;
};

}  // namespace api
