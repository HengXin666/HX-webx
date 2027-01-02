// One app: status, version and update badge, start / stop / restart, logs, update and rollback
import QtQuick
import QtQuick.Layouts
import HxUi

Item {
    id: row
    property var app: ({})
    property bool divider: false
    readonly property bool busy: backend.pending["app:" + app.id] === true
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
                    text: row.app.title; color: Theme.foreground; font.pixelSize: Theme.fontBody; font.weight: Font.DemiBold
                    elide: Text.ElideRight; Layout.maximumWidth: 260
                }
                Badge { visible: row.app.pinned; text: "固定"; tone: "brand"; iconName: "pin" }
                HealthBadge { health: row.app.health; text: row.app.statusText }
                Badge { visible: row.app.updateAvailable; text: "有更新 " + row.app.latest; tone: "info"; iconName: "download" }
            }
            Text {
                text: row.app.id + (row.app.kind ? " · " + row.app.kind : "") + (row.app.version ? " · " + row.app.version : "")
                color: Theme.mutedForeground; font.pixelSize: Theme.fontSmall
                elide: Text.ElideRight; Layout.fillWidth: true
            }
        }
        Spinner { visible: row.busy; running: row.busy; size: 16 }
        Button {
            visible: backend.appUpdates && row.app.updateAvailable
            size: "sm"; kind: "soft"; iconName: "download"; text: "更新"; enabled: !row.busy
            onClicked: backend.appAction(row.app.id, "update")
        }
        IconButton {
            visible: backend.appUpdates && row.app.canRollback
            iconName: "undo-2"; tip: "回滚到 " + row.app.previous; enabled: !row.busy
            onClicked: backend.appAction(row.app.id, "rollback")
        }
        IconButton {
            visible: !!row.app.url
            iconName: "external-link"; tip: "打开 " + row.app.url
            onClicked: backend.openApp(row.app.id)
        }
        IconButton {
            iconName: row.app.running ? "square" : "play"; tip: row.app.running ? "停止" : "启动"
            enabled: !row.busy
            onClicked: backend.appAction(row.app.id, row.app.running ? "stop" : "start")
        }
        IconButton {
            iconName: "rotate-ccw"; tip: "重启"; enabled: !row.busy && row.app.running
            onClicked: backend.appAction(row.app.id, "restart")
        }
        IconButton { iconName: "file-text"; tip: "日志"; onClicked: backend.requestLogs("app", row.app.id) }
    }
}
