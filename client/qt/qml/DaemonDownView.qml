// Shown instead of the pages while hx-webxd does not answer: why, and a button that starts it
import QtQuick
import QtQuick.Layouts
import HxUi

Item {
    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(parent.width - 2 * Theme.space8, 460)
        spacing: Theme.space4
        EmptyState {
            Layout.fillWidth: true
            iconName: backend.state === "connecting" ? "loader-circle" : "unplug"
            title: backend.state === "connecting" ? "正在连接守护进程…" : "守护进程未运行"
            text: (backend.error ? backend.error + "\n" : "") + "hx-webxd 不在时服务和应用照常运行, 只是没人看护"
        }
        RowLayout {
            Layout.alignment: Qt.AlignHCenter
            spacing: Theme.space2
            Button {
                kind: "primary"; iconName: "power"; text: "启动守护进程"
                loading: backend.startingDaemon; onClicked: if (!backend.startingDaemon) backend.startDaemon()
            }
            Button { iconName: "refresh-cw"; text: "重新连接"; onClicked: backend.reconnect() }
        }
        Text {
            Layout.alignment: Qt.AlignHCenter
            text: "systemctl --user start hx-webx.socket hx-webxd.service"
            color: Theme.mutedForeground; font.family: Theme.fontMono; font.pixelSize: Theme.fontSmall
        }
    }
}
