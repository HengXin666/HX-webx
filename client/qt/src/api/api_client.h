// JSON requests to hx-webxd over the chosen endpoint; every /api answer is { ok, data } or { ok: false, error }
#pragma once
#include <QJsonValue>
#include <QNetworkRequest>
#include <QObject>
#include <functional>

#include "api/endpoint.h"

class QNetworkAccessManager;
class QNetworkReply;

namespace api {

struct Reply {
    int status = 0;   // HTTP status; 0 when nothing answered
    bool ok = false;  // 2xx and the envelope said ok
    QJsonValue data;  // the envelope's data
    QString error;    // the envelope's error, or the transport's
    bool unreachable() const { return status == 0; }
};

// Pure: turn a status and body into a Reply (tests feed it fixtures)
Reply parseEnvelope(int status, const QByteArray &body, const QString &transportError = {});

class ApiClient : public QObject {
    Q_OBJECT
public:
    explicit ApiClient(QObject *parent = nullptr);

    void setEndpoint(const Endpoint &ep);
    const Endpoint &endpoint() const { return m_ep; }
    // Reads the endpoint's token file again (the daemon writes a new desktop token on every start)
    void reloadToken();

    // A request carrying the endpoint, the token and a JSON accept header
    QNetworkRequest request(const QString &path) const;
    QNetworkAccessManager *nam() const { return m_nam; }

    using Callback = std::function<void(const Reply &)>;
    void get(const QString &path, QObject *ctx, Callback cb, int timeoutMs = 8000);
    void post(const QString &path, const QJsonValue &body, QObject *ctx, Callback cb, int timeoutMs = 60000);

private:
    void finish(QNetworkReply *r, QObject *ctx, Callback cb);
    QNetworkAccessManager *m_nam;
    Endpoint m_ep;
    QString m_token;
};

}  // namespace api
