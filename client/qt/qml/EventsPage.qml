// 事件: the daemon's event log, newest first, live over the stream
import QtQuick
import QtQuick.Layouts
import HxUi

Page {
    id: page
    title: "事件"
    subtitle: "最近 " + backend.events.length + " 条, 实时更新"
    readonly property var levels: ["", "warn", "error"]
    readonly property var rows: backend.events.filter(e => level.currentIndex === 0
                                                       || (level.currentIndex === 1 ? e.level !== "info" : e.level === "error"))
    actions: [
        SegmentedControl { id: level; size: "sm"; model: ["全部", "警告以上", "错误"] },
        IconButton { iconName: "refresh-cw"; tip: "重新读取"; onClicked: backend.refreshEvents() }
    ]

    EmptyState {
        visible: page.rows.length === 0
        Layout.fillWidth: true
        iconName: "activity"
        title: "没有事件"
    }

    Card {
        visible: page.rows.length > 0
        Layout.fillWidth: true
        padding: Theme.space2
        spacing: 0
        Repeater {
            model: page.rows
            delegate: Item {
                id: ev
                required property var modelData
                required property int index
                Layout.fillWidth: true
                implicitHeight: 40
                Rectangle { visible: ev.index > 0; width: parent.width; height: 1; color: Theme.border }
                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: Theme.space3
                    anchors.rightMargin: Theme.space3
                    spacing: Theme.space3
                    Text {
                        text: Qt.formatDateTime(new Date(ev.modelData.at), "MM-dd hh:mm:ss")
                        color: Theme.mutedForeground; font.family: Theme.fontMono; font.pixelSize: Theme.fontSmall
                    }
                    Item {
                        Layout.preferredWidth: 48
                        implicitHeight: lvl.implicitHeight
                        Badge {
                            id: lvl
                            text: ev.modelData.level
                            tone: ev.modelData.level === "error" ? "danger" : ev.modelData.level === "warn" ? "warning" : "neutral"
                        }
                    }
                    Text {
                        text: ev.modelData.type
                        color: Theme.mutedForeground; font.family: Theme.fontMono; font.pixelSize: Theme.fontSmall
                        Layout.preferredWidth: 150; elide: Text.ElideRight
                    }
                    Text {
                        text: (ev.modelData.service ? ev.modelData.service + ": " : "") + ev.modelData.message
                        color: Theme.foreground; font.pixelSize: Theme.fontBody
                        Layout.fillWidth: true; elide: Text.ElideRight
                    }
                }
            }
        }
    }
}
