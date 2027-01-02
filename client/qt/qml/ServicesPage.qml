// 服务: every registered service with its state and start / stop / restart / open / logs
import QtQuick
import QtQuick.Layouts
import HxUi

Page {
    id: page
    title: "服务"
    readonly property var rows: backend.services.filter(s => !filter.text || s.name.indexOf(filter.text) >= 0
                                                         || s.description.indexOf(filter.text) >= 0)
    readonly property int onlineCount: backend.services.filter(s => s.online).length
    subtitle: backend.services.length + " 个已注册 · " + onlineCount + " 个在线"
    actions: [
        SearchField { id: filter; placeholderText: "筛选服务"; implicitWidth: 200 }
    ]

    EmptyState {
        visible: page.rows.length === 0
        Layout.fillWidth: true
        iconName: "server"
        title: backend.services.length ? "没有匹配的服务" : "还没有注册服务"
        text: backend.services.length ? "换个关键字试试" : "Agent 和脚本通过 POST /api/services 注册"
    }

    Card {
        visible: page.rows.length > 0
        Layout.fillWidth: true
        padding: Theme.space2
        spacing: 0
        Repeater {
            model: page.rows
            delegate: ServiceRow {
                required property var modelData
                required property int index
                svc: modelData
                divider: index > 0
                Layout.fillWidth: true
            }
        }
    }
}
