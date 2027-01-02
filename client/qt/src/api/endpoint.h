// Where hx-webxd answers and which token goes with it: the Unix socket with the desktop token first, then loopback TCP
// with the agent token
#pragma once
#include <QList>
#include <QString>
#include <QUrl>
#include <functional>

namespace api {

struct Endpoint {
    QString socketPath;  // non-empty: HTTP over this Unix socket
    QUrl baseUrl;        // TCP base, or unix+http://localhost for a socket
    QString tokenFile;   // read on every connect: the desktop token changes with each daemon start
    QString label;       // shown in the window: "unix:/run/user/1000/hx-webx/hx-webxd.sock"
    bool isSocket() const { return !socketPath.isEmpty(); }
};

struct EndpointEnv {
    QString runtimeDir;  // XDG_RUNTIME_DIR
    QString configDir;   // XDG_CONFIG_HOME or ~/.config
    QString url;         // HX_WEBX_URL: one explicit TCP base, nothing else tried
    QString socket;      // HX_WEBX_SOCKET: one explicit socket path
    QString tokenFile;   // HX_WEBX_TOKEN_FILE: overrides the token file of the explicit endpoint
    static EndpointEnv fromProcess();
};

// The default loopback port of the daemon's socket unit
inline constexpr int kDefaultPort = 36100;

// Candidates in the order to try; `exists` decides which socket paths are present
QList<Endpoint> resolveEndpoints(const EndpointEnv &env, const std::function<bool(const QString &)> &exists);

// The first line of a token file, trimmed; empty when missing or unreadable
QString readToken(const QString &path);

}  // namespace api
