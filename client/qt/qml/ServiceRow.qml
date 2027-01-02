// One service: status, name and description, port, and its actions
import QtQuick
import QtQuick.Layouts
import HxUi

Item {
    id: row
    property var svc: ({})
    property bool divider: false
    readonly property bool busy: backend.pending["service:" + svc.name] === true
    implicitHeight: 56

    Rectangle { visible: row.divider; width: parent.width; height: 1; color: Theme.border }

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Theme.space3
        anchors.rightMargin: Theme.space2
        spacing: Theme.space3

        ColumnLayout {
            Layout.fillWidth: true
            spacing: 2
            RowLayout {
                spacing: Theme.space2
                Text {
                    text: row.svc.name; color: Theme.foreground; font.pixelSize: Theme.fontBody; font.weight: Font.DemiBold
                    elide: Text.ElideRight; Layout.maximumWidth: 260
                }
                Badge { visible: row.svc.pinned; text: "固定"; tone: "brand"; iconName: "pin" }
                HealthBadge { health: row.svc.health; text: row.svc.statusText }
            }
            Text {
                text: row.svc.description || row.svc.url
                color: Theme.mutedForeground; font.pixelSize: Theme.fontSmall
                elide: Text.ElideRight; Layout.fillWidth: true
            }
        }
        Text {
            text: ":" + row.svc.port
            color: Theme.mutedForeground; font.family: Theme.fontMono; font.pixelSize: Theme.fontSmall
        }
        Spinner { visible: row.busy; running: row.busy; size: 16 }
        IconButton {
            iconName: "external-link"; tip: "在浏览器打开 " + row.svc.url
            enabled: row.svc.online; onClicked: backend.openService(row.svc.name, false)
        }
        IconButton {
            iconName: "route"; tip: "经守护进程的 /proxy 打开"
            enabled: row.svc.online; onClicked: backend.openService(row.svc.name, true)
        }
        IconButton {
            iconName: row.svc.canStop ? "square" : "play"
            tip: row.svc.canStop ? "停止" : (row.svc.canStart ? "启动" : (row.svc.startBlockedReason || "不能启动"))
            enabled: !row.busy && (row.svc.canStop || row.svc.canStart)
            onClicked: backend.serviceAction(row.svc.name, row.svc.canStop ? "stop" : "start")
        }
        IconButton {
            iconName: "rotate-ccw"; tip: "重启"
            enabled: !row.busy && row.svc.canStop
            onClicked: backend.serviceAction(row.svc.name, "restart")
        }
        IconButton { iconName: "file-text"; tip: "日志"; onClicked: backend.requestLogs("service", row.svc.name) }
    }
}
