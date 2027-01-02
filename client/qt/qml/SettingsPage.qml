// 设置: the connection, login autostart, theme and self-update
import QtQuick
import QtQuick.Layouts
import HxUi

Page {
    id: page
    title: "设置"
    signal quitDaemon()

    Card {
        title: "守护进程"
        Layout.fillWidth: true
        KeyValueRow { key: "状态"; value: backend.connected ? "已连接" : backend.state === "connecting" ? "正在连接" : "未运行"; Layout.fillWidth: true }
        KeyValueRow { key: "地址"; value: backend.endpointLabel; mono: true; copyable: true; Layout.fillWidth: true }
        KeyValueRow { visible: backend.connected; key: "版本"; value: backend.daemonVersion; mono: true; Layout.fillWidth: true }
        KeyValueRow {
            visible: backend.connected; key: "进程托管"; Layout.fillWidth: true; wrap: true
            value: backend.unitsManaged ? "systemd --user unit" : backend.unitsReason
        }
        KeyValueRow { visible: !!backend.error && !backend.connected; key: "原因"; value: backend.error; wrap: true; Layout.fillWidth: true }
        RowLayout {
            spacing: Theme.space2
            Button { iconName: "refresh-cw"; text: "重新连接"; onClicked: backend.reconnect() }
            Button {
                visible: !backend.connected; kind: "primary"; iconName: "power"; text: "启动守护进程"
                loading: backend.startingDaemon; onClicked: if (!backend.startingDaemon) backend.startDaemon()
            }
            Button { visible: backend.connected; kind: "danger"; iconName: "power"; text: "退出守护进程…"; onClicked: page.quitDaemon() }
        }
    }

    Card {
        title: "桌面"
        Layout.fillWidth: true
        SettingRow {
            Layout.fillWidth: true
            title: "登录时启动"
            text: "登录后只在托盘, 不弹窗口"
            ToggleSwitch { checked: appSettings.autostart; onToggled: appSettings.autostart = checked }
        }
        SettingRow {
            Layout.fillWidth: true
            divider: true
            title: "主题"
            SegmentedControl {
                size: "sm"
                model: ["跟随系统", "深色", "浅色"]
                currentIndex: Math.max(0, ["system", "dark", "light"].indexOf(appSettings.theme))
                onActivated: i => appSettings.theme = ["system", "dark", "light"][i]
            }
        }
    }

    Card {
        title: "更新"
        Layout.fillWidth: true
        UpdateStatus { updater: appUpdater; showPrefs: true; Layout.fillWidth: true }
    }
}
