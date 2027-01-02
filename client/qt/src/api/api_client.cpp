#include "api/api_client.h"

#include <QJsonDocument>
#include <QJsonObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QPointer>

namespace api {

Reply parseEnvelope(int status, const QByteArray &body, const QString &transportError) {
    Reply r;
    r.status = status;
    if (status == 0) {
        r.error = transportError.isEmpty() ? QStringLiteral("守护进程没有应答") : transportError;
        return r;
    }
    QJsonParseError pe;
    const QJsonDocument doc = QJsonDocument::fromJson(body, &pe);
    const QJsonObject o = doc.object();
    if (pe.error != QJsonParseError::NoError || !doc.isObject()) {
        r.error = status == 304 ? QString() : QStringLiteral("HTTP %1: 回包不是 JSON").arg(status);
        return r;
    }
    r.data = o.value(QStringLiteral("data"));
    r.error = o.value(QStringLiteral("error")).toString();
    r.ok = status >= 200 && status < 300 && o.value(QStringLiteral("ok")).toBool(true);
    if (!r.ok && r.error.isEmpty()) r.error = QStringLiteral("HTTP %1").arg(status);
    return r;
}

ApiClient::ApiClient(QObject *parent) : QObject(parent), m_nam(new QNetworkAccessManager(this)) {}

void ApiClient::setEndpoint(const Endpoint &ep) {
    m_ep = ep;
    reloadToken();
}

void ApiClient::reloadToken() {
    m_token = readToken(m_ep.tokenFile);
}

QNetworkRequest ApiClient::request(const QString &path) const {
    QUrl url = m_ep.baseUrl;
    const int q = path.indexOf('?');
    url.setPath(url.path().chopped(url.path().endsWith('/') ? 1 : 0) + (q < 0 ? path : path.left(q)));
    if (q >= 0) url.setQuery(path.mid(q + 1));
    QNetworkRequest req(url);
    if (m_ep.isSocket()) req.setAttribute(QNetworkRequest::FullLocalServerNameAttribute, m_ep.socketPath);
    req.setRawHeader("Accept", "application/json");
    if (!m_token.isEmpty()) req.setRawHeader("Authorization", "Bearer " + m_token.toUtf8());
    req.setAttribute(QNetworkRequest::RedirectPolicyAttribute, QNetworkRequest::ManualRedirectPolicy);
    return req;
}

void ApiClient::get(const QString &path, QObject *ctx, Callback cb, int timeoutMs) {
    QNetworkRequest req = request(path);
    req.setTransferTimeout(timeoutMs);
    finish(m_nam->get(req), ctx, std::move(cb));
}

void ApiClient::post(const QString &path, const QJsonValue &body, QObject *ctx, Callback cb, int timeoutMs) {
    QNetworkRequest req = request(path);
    req.setTransferTimeout(timeoutMs);
    req.setHeader(QNetworkRequest::ContentTypeHeader, QStringLiteral("application/json"));
    const QByteArray payload =
        body.isObject() ? QJsonDocument(body.toObject()).toJson(QJsonDocument::Compact) : QByteArray("{}");
    finish(m_nam->post(req, payload), ctx, std::move(cb));
}

void ApiClient::finish(QNetworkReply *r, QObject *ctx, Callback cb) {
    QPointer<QObject> guard(ctx);
    connect(r, &QNetworkReply::finished, this, [r, guard, cb = std::move(cb)] {
        r->deleteLater();
        const int status = r->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const Reply rep = parseEnvelope(status, r->readAll(), status == 0 ? r->errorString() : QString());
        if (guard && cb) cb(rep);
    });
}

}  // namespace api
