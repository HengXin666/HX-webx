#include "core/backend.h"

#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>

namespace {
constexpr int kMaxEvents = 200;

QJsonObject readData(const QString &path) {
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) return {};
    return QJsonDocument::fromJson(f.readAll()).object().value(QStringLiteral("data")).toObject();
}
}  // namespace

Backend::Backend(QObject *parent) : QObject(parent), m_stream(&m_client) {
    m_retry.setSingleShot(true);
    connect(&m_retry, &QTimer::timeout, this, &Backend::probe);
    m_appsDebounce.setSingleShot(true);
    m_appsDebounce.setInterval(300);
    connect(&m_appsDebounce, &QTimer::timeout, this, &Backend::fetchApps);
    connect(&m_stream, &api::EventStream::event, this, &Backend::onStreamEvent);
    connect(&m_stream, &api::EventStream::closed, this, [this](int status, const QString &err) {
        if (m_fixture) return;
        if (m_daemonQuit) return setState(QStringLiteral("down"), QStringLiteral("守护进程已退出"));
        setState(QStringLiteral("connecting"), status == 0 ? err : QStringLiteral("事件流断开 (HTTP %1)").arg(status));
        scheduleReconnect();
    });
    updateTray();
}

void Backend::start() {
    probe();
}

void Backend::reconnect() {
    if (m_fixture) return;
    m_daemonQuit = false;
    m_backoff.reset();
    m_retry.stop();
    probe();
}

void Backend::probe() {
    ++m_generation;
    m_stream.close();
    m_endpoints =
        api::resolveEndpoints(api::EndpointEnv::fromProcess(), [](const QString &p) { return QFile::exists(p); });
    if (m_state != QLatin1String("down")) setState(QStringLiteral("connecting"), m_error);
    tryEndpoint(0, false);
}

void Backend::tryEndpoint(int index, bool retriedToken) {
    if (index >= m_endpoints.size()) {
        setState(QStringLiteral("down"), m_error.isEmpty() ? QStringLiteral("守护进程没有应答") : m_error);
        scheduleReconnect();
        return;
    }
    if (!retriedToken) m_client.setEndpoint(m_endpoints.at(index));
    const int gen = m_generation;
    m_client.get(QStringLiteral("/api/snapshot"), this, [this, index, retriedToken, gen](const api::Reply &r) {
        if (gen != m_generation) return;
        if (r.unreachable()) {
            m_error = r.error;
            return tryEndpoint(index + 1, false);
        }
        if (r.status == 401 && !retriedToken) {
            m_client.reloadToken();
            return tryEndpoint(index, true);
        }
        if (!r.ok) {
            // 401 with a fresh token, or 503 while the daemon opens its store: it is there but not usable yet
            setState(QStringLiteral("down"),
                     r.status == 401
                         ? QStringLiteral("认证失败: 读不到有效的 token (%1)").arg(m_client.endpoint().tokenFile)
                         : r.error);
            return scheduleReconnect();
        }
        applySnapshot(r.data.toObject());
        onConnected();
    });
}

void Backend::onConnected() {
    m_backoff.reset();
    setState(QStringLiteral("connected"));
    m_stream.open();
    fetchApps();
    refreshEvents();
}

void Backend::scheduleReconnect() {
    if (m_fixture || m_daemonQuit || m_retry.isActive()) return;
    m_retry.start(m_backoff.next());
}

void Backend::setState(const QString &state, const QString &error) {
    const bool was = connected();
    if (state == m_state && error == m_error) return;
    m_state = state;
    m_error = error;
    emit connectionChanged();
    if (was != connected()) updateTray();
}

void Backend::fetchSnapshot() {
    const int gen = m_generation;
    m_client.get(QStringLiteral("/api/snapshot"), this, [this, gen](const api::Reply &r) {
        if (gen == m_generation && r.ok) applySnapshot(r.data.toObject());
    });
}

void Backend::fetchApps() {
    if (m_fixture) return;
    const int gen = m_generation;
    m_client.get(QStringLiteral("/api/apps"), this, [this, gen](const api::Reply &r) {
        if (gen == m_generation && r.ok) applyApps(r.data.toObject());
    });
}

void Backend::refreshEvents() {
    if (m_fixture) return;
    const int gen = m_generation;
    m_client.get(QStringLiteral("/api/ops/events?limit=%1").arg(kMaxEvents), this, [this, gen](const api::Reply &r) {
        if (gen == m_generation && r.ok) applyEvents(r.data.toObject());
    });
}

void Backend::applySnapshot(const QJsonObject &data) {
    m_snapshot = api::parseSnapshot(data);
    emit dataChanged();
    updateTray();
}

void Backend::applyApps(const QJsonObject &data) {
    m_apps = api::parseApps(data);
    emit appsChanged();
    updateTray();
}

void Backend::applyEvents(const QJsonObject &data) {
    m_events = api::parseEvents(data);
    emit eventsChanged();
}

void Backend::onStreamEvent(const QByteArray &name, const QByteArray &data) {
    if (name == "snapshot") {
        fetchSnapshot();
        m_appsDebounce.start();
    } else if (name == "ops") {
        const api::Event e = api::parseEvent(QJsonDocument::fromJson(data).object());
        if (e.id != 0 && !m_events.isEmpty() && m_events.constFirst().id == e.id) return;
        m_events.prepend(e);
        while (m_events.size() > kMaxEvents) m_events.removeLast();
        emit eventsChanged();
        // app units change without touching the snapshot; their supervisor logs an event when they do
        m_appsDebounce.start();
    }
}

void Backend::updateTray() {
    const tray::State next = tray::reduce(connected(), m_snapshot.services, m_apps, m_error);
    if (next == m_tray && next.tooltip == m_tray.tooltip) return;
    m_tray = next;
    emit trayChanged();
}

bool Backend::loadFixture(const QString &dir) {
    const QJsonObject snap = readData(dir + QStringLiteral("/snapshot.json"));
    if (snap.isEmpty()) return false;
    m_fixture = true;
    ++m_generation;
    m_client.setEndpoint({QString(), QUrl(), QString(), QStringLiteral("unix:$XDG_RUNTIME_DIR/hx-webx/hx-webxd.sock")});
    applySnapshot(snap);
    applyApps(readData(dir + QStringLiteral("/apps.json")));
    applyEvents(readData(dir + QStringLiteral("/events.json")));
    setState(QStringLiteral("connected"));
    updateTray();
    return true;
}

void Backend::fixtureDown(const QString &reason) {
    m_fixture = true;
    setState(QStringLiteral("down"), reason);
    updateTray();
}

QVariantList Backend::services() const {
    QVariantList out;
    for (const auto &s : m_snapshot.services) out << s.toVariant();
    return out;
}

QVariantList Backend::groups() const {
    QVariantList out;
    for (const auto &g : m_snapshot.groups) out << g.toVariant();
    return out;
}

QVariantList Backend::apps() const {
    QVariantList out;
    for (const auto &a : m_apps) out << a.toVariant();
    return out;
}

bool Backend::appUpdates() const {
    for (const auto &a : m_apps)
        if (!a.latest.isEmpty() || !a.previous.isEmpty()) return true;
    return false;
}

QVariantList Backend::events() const {
    QVariantList out;
    for (const auto &e : m_events) out << e.toVariant();
    return out;
}
