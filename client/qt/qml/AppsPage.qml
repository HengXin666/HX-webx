// 应用: registered desktop apps, each in its own unit; update and rollback only when the daemon publishes releases
import QtQuick
import QtQuick.Layouts
import HxUi

Page {
    id: page
    title: "应用"
    subtitle: backend.apps.length + " 个已登记 · " + backend.apps.filter(a => a.running).length + " 个在运行"

    EmptyState {
        visible: backend.apps.length === 0
        Layout.fillWidth: true
        iconName: "app-window"
        title: "还没有登记应用"
        text: "用 hx-webxd app register 登记一个应用"
    }

    Card {
        visible: backend.apps.length > 0
        Layout.fillWidth: true
        padding: Theme.space2
        spacing: 0
        Repeater {
            model: backend.apps
            delegate: AppRow {
                required property var modelData
                required property int index
                app: modelData
                divider: index > 0
                Layout.fillWidth: true
            }
        }
    }
}
