// HX-Webx panel widget: HX apps and web services of hx-webxd with their state, one click to open / start / stop /
// restart, and a badge on the panel icon (green all ok, amber something down, red daemon not running).
// Data path: plain XMLHttpRequest to the daemon's loopback TCP port. hx-webxd trusts a loopback peer of the same uid
// (internal/api/guard.go PeerContext), so no token is normally needed; on 401 the desktop / agent token files are read
// once through the executable data engine and sent as Bearer. Why not D-Bus org.hx.Webx1:
// .agents/notes/implemented/architecture/2027-01-02-plasmoid-http-data-path.md
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls as QQC2
import org.kde.plasma.plasmoid
import org.kde.plasma.components as PlasmaComponents
import org.kde.plasma.extras as PlasmaExtras
import org.kde.plasma.plasma5support as P5Support
import org.kde.kirigami as Kirigami

PlasmoidItem {
    id: root

    readonly property string base: (Plasmoid.configuration.baseUrl || "http://127.0.0.1:36000").replace(/\/+$/, "")
    property bool daemonUp: false
    property bool everAnswered: false
    property string error: ""
    property string etag: ""
    property var services: []
    property var apps: []
    property int attention: 0      // services needing attention (snapshot.attention.total) + failed apps
    property string token: ""
    property double tokenReadAt: 0   // the desktop token changes on every daemon start, so a later 401 reads it again
    property var busy: ({})        // "svc:name" / "app:id" -> true while an action runs
    property bool pinnedOnly: Plasmoid.configuration.pinnedOnly

    // ---- state of one row, as the owner reads it ----
    function svcState(s) {
        const st = s.run ? s.run.state : "unmanaged";
        if (st === "running" || (st === "unmanaged" && s.online)) return "ok";
        if (st === "stopped") return "stopped";
        return "down";   // failed, degraded, or an unmanaged service that does not answer (attention.offline)
    }
    function appState(a) {
        if (a.running) return "ok";
        if (a.status && a.status.active === "failed") return "down";
        return "stopped";
    }
    function svcUrl(s) {
        const h = (!s.host || s.host === "0.0.0.0" || s.host === "::") ? "127.0.0.1" : s.host;
        return (s.protocol || "http") + "://" + h + ":" + s.port + (s.path || "/");
    }
    readonly property var rows: {
        const out = [];
        for (const s of services) {
            if (pinnedOnly && !s.pinned) continue;
            out.push({ kind: "svc", key: s.name, title: s.name, sub: s.description || (":" + s.port), state: svcState(s),
                       url: svcUrl(s), canStart: !!(s.run && s.run.canStart), canStop: !!(s.run && s.run.canStop),
                       why: (s.run && (s.run.note || s.run.startBlockedReason)) || "" });
        }
        for (const a of apps) {
            if (pinnedOnly && !a.pinned) continue;
            const st = appState(a);
            out.push({ kind: "app", key: a.id, title: a.title || a.id, sub: "应用", state: st, url: a.url || "",
                       canStart: st !== "ok", canStop: st === "ok", why: "" });
        }
        return out;
    }
    readonly property string level: !daemonUp ? "daemon" : (attention > 0 ? "warn" : "ok")
    readonly property color levelColor: level === "ok" ? Kirigami.Theme.positiveTextColor
                                       : level === "warn" ? Kirigami.Theme.neutralTextColor : Kirigami.Theme.negativeTextColor

    // ---- HTTP ----
    function request(method, path, onDone, timeoutMs) {
        const xhr = new XMLHttpRequest();
        xhr.open(method, base + path);
        if (token) xhr.setRequestHeader("Authorization", "Bearer " + token);
        if (method === "GET" && path === "/api/snapshot" && etag) xhr.setRequestHeader("If-None-Match", etag);
        if (method !== "GET") xhr.setRequestHeader("Content-Type", "application/json");
        xhr.timeout = timeoutMs || 2500;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== XMLHttpRequest.DONE) return;
            if (xhr.status === 401 && Date.now() - tokenReadAt > 30000) readToken();
            let body = null;
            try { body = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { }
            onDone(xhr, body);
        };
        xhr.send(method === "GET" ? null : "{}");
    }

    function poll() {
        request("GET", "/api/snapshot", function (xhr, body) {
            if (xhr.status === 0) { daemonUp = false; error = "连不上 " + base; return; }
            if (xhr.status === 304) { daemonUp = true; return pollApps(); }
            if (xhr.status !== 200 || !body || !body.data) {
                daemonUp = false;
                error = (body && body.error) || ("HTTP " + xhr.status);
                return;
            }
            etag = xhr.getResponseHeader("ETag") || "";
            services = body.data.services || [];
            snapAttention = (body.data.attention && body.data.attention.total) || 0;
            daemonUp = true; everAnswered = true; error = "";
            pollApps();
        });
    }
    property int snapAttention: 0
    function pollApps() {
        request("GET", "/api/apps", function (xhr, body) {
            if (xhr.status === 200 && body && body.data) apps = body.data.apps || [];
            let failed = 0;
            for (const a of apps) if (appState(a) === "down") failed++;
            attention = snapAttention + failed;
        });
    }

    function act(row, verb) {
        const k = row.kind + ":" + row.key;
        setBusy(k, true);
        const path = (row.kind === "svc" ? "/api/services/" : "/api/apps/") + encodeURIComponent(row.key) + "/";
        const done = function (xhr, body) {
            setBusy(k, false);
            error = (xhr.status >= 200 && xhr.status < 300) ? "" : (row.title + ": " + ((body && body.error) || ("HTTP " + xhr.status)));
            etag = "";
            poll();
        };
        // services have no restart route: stop, then start
        if (row.kind === "svc" && verb === "restart")
            request("POST", path + "stop", function () { request("POST", path + "start", done, 30000); }, 30000);
        else
            request("POST", path + verb, done, 30000);
    }
    function setBusy(k, on) { const b = Object.assign({}, busy); if (on) b[k] = true; else delete b[k]; busy = b; }

    function open(row) {
        if (row.url) Qt.openUrlExternally(row.url);
        else if (row.kind === "app") act(row, "start");
    }

    // ---- token fallback and daemon start, through the executable engine (QML cannot read files or run commands) ----
    function readToken() {
        tokenReadAt = Date.now();
        exec.connectSource("sh -c 'r=\"${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/hx-webx/token\"; c=\"${XDG_CONFIG_HOME:-$HOME/.config}/hx-webx/agent-token\";"
                           + " printf \"token:\"; cat \"$r\" 2>/dev/null || cat \"$c\" 2>/dev/null; echo'");
    }
    function startDaemon() {
        error = "正在启动 hx-webxd…";
        exec.connectSource(Plasmoid.configuration.startCommand + " #start");
        retry.restart();
    }
    P5Support.DataSource {
        id: exec
        engine: "executable"
        connectedSources: []
        onNewData: (source, data) => {
            const out = data["stdout"] || "";
            if (out.startsWith("token:")) root.token = out.slice(6).trim();
            else if ((data["exit code"] || 0) !== 0) root.error = "启动失败: " + ((data["stderr"] || "").trim() || ("退出码 " + data["exit code"]));
            disconnectSource(source);
            root.etag = "";
            root.poll();
        }
    }
    Timer { id: retry; interval: 1500; onTriggered: root.poll() }

    // poll the ETag snapshot every 3 s while open, every 15 s while collapsed
    Timer {
        interval: root.expanded ? 3000 : 15000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: root.poll()
    }
    onExpandedChanged: if (root.expanded) root.poll()

    Plasmoid.icon: "network-server"
    switchWidth: Kirigami.Units.gridUnit * 12
    switchHeight: Kirigami.Units.gridUnit * 10
    toolTipMainText: "HX-Webx"
    toolTipSubText: level === "daemon" ? ("守护进程未运行" + (error ? "\n" + error : ""))
                  : level === "warn" ? (attention + " 项异常") : "全部正常"

    compactRepresentation: MouseArea {
        onClicked: root.expanded = !root.expanded
        Kirigami.Icon {
            anchors.fill: parent
            source: Plasmoid.icon
            active: parent.containsMouse
        }
        Rectangle {
            width: Math.max(6, Math.round(parent.height * 0.34)); height: width; radius: width / 2
            anchors.right: parent.right; anchors.bottom: parent.bottom
            color: root.levelColor
            border.color: Kirigami.Theme.backgroundColor; border.width: 1
        }
        hoverEnabled: true
    }

    fullRepresentation: PlasmaExtras.Representation {
        Layout.minimumWidth: Kirigami.Units.gridUnit * 18
        Layout.minimumHeight: Kirigami.Units.gridUnit * 12
        Layout.preferredWidth: Kirigami.Units.gridUnit * 22
        Layout.preferredHeight: Kirigami.Units.gridUnit * 24
        collapseMarginsHint: true

        header: PlasmaExtras.PlasmoidHeading {
            RowLayout {
                anchors.fill: parent
                Rectangle { implicitWidth: Kirigami.Units.smallSpacing * 2; implicitHeight: implicitWidth; radius: width / 2; color: root.levelColor }
                PlasmaExtras.Heading {
                    Layout.fillWidth: true; level: 4
                    text: root.level === "daemon" ? "守护进程未运行" : root.level === "warn" ? (root.attention + " 项异常") : "全部正常"
                }
                PlasmaComponents.TabBar {
                    visible: root.daemonUp
                    currentIndex: root.pinnedOnly ? 0 : 1
                    PlasmaComponents.TabButton { text: "固定"; onClicked: root.pinnedOnly = true }
                    PlasmaComponents.TabButton { text: "全部"; onClicked: root.pinnedOnly = false }
                }
                PlasmaComponents.ToolButton {
                    icon.name: "internet-web-browser"; visible: root.daemonUp
                    PlasmaComponents.ToolTip { text: "打开 Web 控制台" }
                    onClicked: Qt.openUrlExternally(root.base + "/")
                }
            }
        }

        ColumnLayout {
            anchors.fill: parent
            spacing: 0

            PlasmaComponents.Label {
                Layout.fillWidth: true; Layout.margins: Kirigami.Units.smallSpacing
                visible: root.error.length > 0 && root.daemonUp
                text: root.error; wrapMode: Text.Wrap; color: Kirigami.Theme.negativeTextColor
            }

            PlasmaExtras.PlaceholderMessage {
                Layout.fillWidth: true; Layout.fillHeight: true
                visible: !root.daemonUp
                iconName: "network-server"
                text: "hx-webxd 没有运行"
                explanation: root.error
                helpfulAction: QQC2.Action { icon.name: "media-playback-start"; text: "启动守护进程"; onTriggered: root.startDaemon() }
            }

            PlasmaComponents.ScrollView {
                Layout.fillWidth: true; Layout.fillHeight: true
                visible: root.daemonUp
                ListView {
                    model: root.rows
                    clip: true
                    PlasmaExtras.PlaceholderMessage {
                        anchors.centerIn: parent; width: parent.width - Kirigami.Units.gridUnit * 2
                        visible: parent.count === 0
                        text: root.pinnedOnly ? "没有固定的服务或应用" : "还没有注册服务或应用"
                    }
                    delegate: PlasmaComponents.ItemDelegate {
                        id: item
                        required property var modelData
                        readonly property bool working: !!root.busy[modelData.kind + ":" + modelData.key]
                        width: ListView.view.width
                        onClicked: root.open(modelData)
                        contentItem: RowLayout {
                            Rectangle {
                                implicitWidth: Kirigami.Units.smallSpacing * 2; implicitHeight: implicitWidth; radius: width / 2
                                color: item.modelData.state === "ok" ? Kirigami.Theme.positiveTextColor
                                     : item.modelData.state === "down" ? Kirigami.Theme.negativeTextColor : Kirigami.Theme.disabledTextColor
                            }
                            Kirigami.Icon {
                                implicitWidth: Kirigami.Units.iconSizes.small; implicitHeight: implicitWidth
                                source: item.modelData.kind === "app" ? "application-x-executable" : "applications-internet"
                            }
                            ColumnLayout {
                                Layout.fillWidth: true; spacing: 0
                                PlasmaComponents.Label { Layout.fillWidth: true; text: item.modelData.title; elide: Text.ElideRight }
                                PlasmaComponents.Label {
                                    Layout.fillWidth: true; elide: Text.ElideRight; opacity: 0.6
                                    font: Kirigami.Theme.smallFont
                                    text: item.modelData.state === "down" && item.modelData.why ? item.modelData.why : item.modelData.sub
                                }
                            }
                            PlasmaComponents.BusyIndicator { visible: item.working; implicitWidth: Kirigami.Units.iconSizes.small; implicitHeight: implicitWidth }
                            PlasmaComponents.ToolButton {
                                visible: !item.working && item.modelData.canStart; icon.name: "media-playback-start"
                                PlasmaComponents.ToolTip { text: "启动" }
                                onClicked: root.act(item.modelData, "start")
                            }
                            PlasmaComponents.ToolButton {
                                visible: !item.working && item.modelData.canStop; icon.name: "view-refresh"
                                PlasmaComponents.ToolTip { text: "重启" }
                                onClicked: root.act(item.modelData, "restart")
                            }
                            PlasmaComponents.ToolButton {
                                visible: !item.working && item.modelData.canStop; icon.name: "media-playback-stop"
                                PlasmaComponents.ToolTip { text: "停止" }
                                onClicked: root.act(item.modelData, "stop")
                            }
                        }
                    }
                }
            }
        }
    }
}
