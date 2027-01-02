// The window's and the tray's view of hx-webxd: finds the daemon, keeps the last snapshot, apps and events, follows
// /api/stream and reconnects with backoff; actions go through here so both surfaces stay in step
#pragma once
#include <QJsonObject>
#include <QObject>
#include <QTimer>
#include <QVariantList>
#include <QVariantMap>

#include "api/api_client.h"
#include "api/event_stream.h"
#include "api/types.h"
#include "core/backoff.h"
#include "core/tray_state.h"

class Backend : public QObject {
    Q_OBJECT
    Q_PROPERTY(QString state READ state NOTIFY connectionChanged)
    Q_PROPERTY(bool connected READ connected NOTIFY connectionChanged)
    Q_PROPERTY(QString error READ error NOTIFY connectionChanged)
    Q_PROPERTY(QString endpointLabel READ endpointLabel NOTIFY connectionChanged)
    Q_PROPERTY(QString daemonVersion READ daemonVersion NOTIFY dataChanged)
    Q_PROPERTY(bool unitsManaged READ unitsManaged NOTIFY dataChanged)
    Q_PROPERTY(QString unitsReason READ unitsReason NOTIFY dataChanged)
    Q_PROPERTY(QVariantList services READ services NOTIFY dataChanged)
    Q_PROPERTY(QVariantList groups READ groups NOTIFY dataChanged)
    Q_PROPERTY(QVariantList apps READ apps NOTIFY appsChanged)
    Q_PROPERTY(bool appUpdates READ appUpdates NOTIFY appsChanged)
    Q_PROPERTY(QVariantList events READ events NOTIFY eventsChanged)
    Q_PROPERTY(QString trayLevel READ trayLevel NOTIFY trayChanged)
    Q_PROPERTY(QString trayTooltip READ trayTooltip NOTIFY trayChanged)
    Q_PROPERTY(bool startingDaemon READ startingDaemon NOTIFY connectionChanged)
    Q_PROPERTY(QVariantMap pending READ pending NOTIFY pendingChanged)
public:
    explicit Backend(QObject *parent = nullptr);

    // Probe the endpoints and follow the stream from here on
    void start();
    // No network: show the daemon as answered by these files (snapshot.json, apps.json, events.json: each a full
    // { ok, data } body). Screenshots and tests
    bool loadFixture(const QString &dir);
    // Fixture mode: the daemon-down state with this reason (screenshots)
    void fixtureDown(const QString &reason);

    QString state() const { return m_state; }
    bool connected() const { return m_state == QLatin1String("connected"); }
    QString error() const { return m_error; }
    QString endpointLabel() const { return m_client.endpoint().label; }
    QString daemonVersion() const { return m_snapshot.version; }
    bool unitsManaged() const { return m_snapshot.unitsManaged; }
    QString unitsReason() const { return m_snapshot.execDetail; }
    QVariantList services() const;
    QVariantList groups() const;
    QVariantList apps() const;
    bool appUpdates() const;
    QVariantList events() const;
    QString trayLevel() const { return tray::levelName(m_tray.level); }
    QString trayTooltip() const { return m_tray.tooltip; }
    bool startingDaemon() const { return m_startingDaemon; }
    QVariantMap pending() const { return m_pending; }

    const QList<api::Service> &serviceList() const { return m_snapshot.services; }
    const QList<api::App> &appList() const { return m_apps; }
    const tray::State &trayState() const { return m_tray; }
    api::ApiClient *client() { return &m_client; }

    Q_INVOKABLE void reconnect();
    // systemctl --user start hx-webx.socket hx-webxd.service, then reconnect
    Q_INVOKABLE void startDaemon();
    // POST /api/daemon/quit: the daemon exits and is not started again; managed processes keep running
    Q_INVOKABLE void quitDaemon();
    // verb: start | stop | restart
    Q_INVOKABLE void serviceAction(const QString &name, const QString &verb);
    Q_INVOKABLE void openService(const QString &name, bool viaProxy = false);
    Q_INVOKABLE void groupAction(const QString &name, const QString &verb);
    // verb: start | stop | restart | update | rollback
    Q_INVOKABLE void appAction(const QString &id, const QString &verb);
    Q_INVOKABLE void openApp(const QString &id);
    // kind: service | app; answers with logsReady
    Q_INVOKABLE void requestLogs(const QString &kind, const QString &id);
    Q_INVOKABLE void refreshEvents();

signals:
    void connectionChanged();
    void dataChanged();
    void appsChanged();
    void eventsChanged();
    void trayChanged();
    void pendingChanged();
    void toast(const QString &text, bool error);
    void logsReady(const QString &title, const QString &text);

private:
    void probe();
    void tryEndpoint(int index, bool retriedToken);
    void setState(const QString &state, const QString &error = {});
    void scheduleReconnect();
    void onConnected();
    void fetchSnapshot();
    void fetchApps();
    void applySnapshot(const QJsonObject &data);
    void applyApps(const QJsonObject &data);
    void applyEvents(const QJsonObject &data);
    void onStreamEvent(const QByteArray &name, const QByteArray &data);
    void updateTray();
    void setPending(const QString &key, bool on);
    void post(const QString &key, const QString &path, const QString &done);

    api::ApiClient m_client;
    api::EventStream m_stream;
    QList<api::Endpoint> m_endpoints;
    QString m_state = QStringLiteral("connecting");
    QString m_error;
    api::Snapshot m_snapshot;
    QList<api::App> m_apps;
    QList<api::Event> m_events;
    tray::State m_tray;
    Backoff m_backoff;
    QTimer m_retry, m_appsDebounce;
    QVariantMap m_pending;
    bool m_startingDaemon = false;
    bool m_fixture = false;
    // set once the user quit the daemon: probing its socket would start it again through socket activation
    bool m_daemonQuit = false;
    int m_generation = 0;  // bumps on every probe; answers for an older one are dropped
};
