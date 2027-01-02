#include "api/event_stream.h"

#include <QNetworkAccessManager>
#include <QNetworkReply>

#include "api/api_client.h"

namespace api {

EventStream::EventStream(ApiClient *client, QObject *parent) : QObject(parent), m_client(client) {}

EventStream::~EventStream() {
    close();
}

void EventStream::open() {
    close();
    m_parser.reset();
    m_announced = false;
    QNetworkRequest req = m_client->request(QStringLiteral("/api/stream"));
    req.setRawHeader("Accept", "text/event-stream");
    req.setAttribute(QNetworkRequest::CacheLoadControlAttribute, QNetworkRequest::AlwaysNetwork);
    // the server sends a comment every 25 s; a minute of silence means the connection is gone
    req.setTransferTimeout(60000);
    QNetworkReply *r = m_client->nam()->get(req);
    m_reply = r;
    connect(r, &QNetworkReply::readyRead, this, [this, r] {
        if (r != m_reply) return;
        const int status = r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        if (status != 200) return;
        if (!m_announced) {
            m_announced = true;
            emit opened();
        }
        for (const SseEvent &e : m_parser.feed(r->readAll())) emit event(e.event, e.data);
    });
    connect(r, &QNetworkReply::finished, this, [this, r] {
        r->deleteLater();
        if (r != m_reply) return;
        m_reply = nullptr;
        const int status = r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        emit closed(status, r->error() == QNetworkReply::NoError ? QStringLiteral("事件流结束") : r->errorString());
    });
}

void EventStream::close() {
    if (!m_reply) return;
    QNetworkReply *r = m_reply;
    m_reply = nullptr;
    r->abort();
    r->deleteLater();
}

}  // namespace api
