#include "api/endpoint.h"

#include <QDir>
#include <QFile>

namespace api {

EndpointEnv EndpointEnv::fromProcess() {
    EndpointEnv e;
    e.runtimeDir = qEnvironmentVariable("XDG_RUNTIME_DIR");
    e.configDir = qEnvironmentVariable("XDG_CONFIG_HOME");
    if (e.configDir.isEmpty()) e.configDir = QDir::homePath() + QStringLiteral("/.config");
    e.url = qEnvironmentVariable("HX_WEBX_URL");
    e.socket = qEnvironmentVariable("HX_WEBX_SOCKET");
    e.tokenFile = qEnvironmentVariable("HX_WEBX_TOKEN_FILE");
    return e;
}

namespace {

Endpoint socketEndpoint(const QString &path, const QString &token) {
    // Qt sends a request over the local socket only for the unix+http scheme
    return {path, QUrl(QStringLiteral("unix+http://localhost")), token, QStringLiteral("unix:") + path};
}

Endpoint tcpEndpoint(const QString &url, const QString &token) {
    QUrl u(url);
    return {QString(), u, token, u.toString(QUrl::RemovePath | QUrl::RemoveQuery)};
}

}  // namespace

QList<Endpoint> resolveEndpoints(const EndpointEnv &env, const std::function<bool(const QString &)> &exists) {
    const QString agentToken = env.configDir + QStringLiteral("/hx-webx/agent-token");
    const QString desktopToken =
        env.runtimeDir.isEmpty() ? QString() : env.runtimeDir + QStringLiteral("/hx-webx/token");
    if (!env.socket.isEmpty())
        return {socketEndpoint(env.socket, env.tokenFile.isEmpty() ? desktopToken : env.tokenFile)};
    if (!env.url.isEmpty()) return {tcpEndpoint(env.url, env.tokenFile.isEmpty() ? agentToken : env.tokenFile)};
    QList<Endpoint> out;
    if (!env.runtimeDir.isEmpty()) {
        // hx-webxd serve's default socket, then the one the socket unit holds (%t/hx-webxd.sock)
        for (const QString &p : {env.runtimeDir + QStringLiteral("/hx-webx/hx-webxd.sock"),
                                 env.runtimeDir + QStringLiteral("/hx-webxd.sock")})
            if (exists(p)) out << socketEndpoint(p, desktopToken);
    }
    out << tcpEndpoint(QStringLiteral("http://127.0.0.1:%1").arg(kDefaultPort), agentToken);
    return out;
}

QString readToken(const QString &path) {
    if (path.isEmpty()) return {};
    QFile f(path);
    if (!f.open(QIODevice::ReadOnly)) return {};
    return QString::fromUtf8(f.readLine(4096)).trimmed();
}

}  // namespace api
