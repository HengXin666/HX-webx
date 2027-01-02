// The sidebar footer's daemon line: connected, reconnecting or down, with the endpoint in its tooltip
import QtQuick
import QtQuick.Layouts
import HxUi

Item {
    implicitHeight: 36
    implicitWidth: 200
    readonly property string st: backend.state
    StatusLine {
        anchors.fill: parent
        anchors.leftMargin: Theme.space3
        anchors.rightMargin: Theme.space3
        iconName: st === "connected" ? "plug-zap" : st === "connecting" ? "loader-circle" : "unplug"
        tone: st === "connected" ? (backend.trayLevel === "ok" ? "success" : "warning") : st === "connecting" ? "info" : "danger"
        text: st === "connected" ? (backend.trayLevel === "ok" ? "守护进程在线" : "有服务需要处理")
              : st === "connecting" ? "正在连接…" : "守护进程未运行"
    }
    HoverHandler { id: hover }
    Tooltip { text: backend.endpointLabel + (backend.error ? "\n" + backend.error : ""); shown: hover.hovered }
}
