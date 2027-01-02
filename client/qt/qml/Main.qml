// The main window: services, groups, apps, events and settings; closing it hides to the tray (main.cpp decides)
import QtQuick
import QtQuick.Layouts
import HxUi

AppWindow {
    id: root
    width: 1080
    height: 700
    minimumWidth: 760
    minimumHeight: 480
    visible: false
    closeHides: true
    titleText: "HX-Webx"

    // services | groups | apps | events | settings
    property string page: "services"
    property bool trayAvailable: true
    readonly property bool live: backend.connected

    function confirmQuitDaemon() { quitDaemonDialog.open() }

    Binding { target: Theme; property: "mode"; value: appSettings.theme }

    // Ctrl+W and the standard close key hide like the close button does
    Shortcut { sequences: [StandardKey.Close, "Ctrl+W"]; onActivated: root.close() }

    Connections {
        target: backend
        function onToast(text, error) { root.toast(text, error ? "error" : "success") }
        function onLogsReady(title, text) { logs.show(title, text) }
    }
    Connections {
        target: appSettings
        function onError(message) { root.toast(message, "error") }
    }

    sidebar: Sidebar {
        appName: "HX-Webx"
        appVersion: "v" + clientVersion
        appIcon: "qrc:/icons/hx-webx-64.png"
        SidebarSection { text: "守护进程" }
        SidebarItem {
            text: "服务"; iconName: "server"; selected: root.page === "services"; onClicked: root.page = "services"
            count: root.live ? backend.services.length : -1
        }
        SidebarItem {
            text: "服务组"; iconName: "layers"; selected: root.page === "groups"; onClicked: root.page = "groups"
            count: root.live ? backend.groups.length : -1
        }
        SidebarItem {
            text: "应用"; iconName: "app-window"; selected: root.page === "apps"; onClicked: root.page = "apps"
            count: root.live ? backend.apps.length : -1
        }
        SidebarItem { text: "事件"; iconName: "activity"; selected: root.page === "events"; onClicked: root.page = "events" }
        footer: [
            StatusChip {},
            SidebarItem { text: "设置"; iconName: "settings"; selected: root.page === "settings"; onClicked: root.page = "settings" }
        ]
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        UpdateBanner { updater: appUpdater; showNotes: false; Layout.fillWidth: true }
        StackLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            currentIndex: !root.live && root.page !== "settings" ? 5
                          : ["services", "groups", "apps", "events", "settings"].indexOf(root.page)
            ServicesPage {}
            GroupsPage {}
            AppsPage {}
            EventsPage {}
            SettingsPage { onQuitDaemon: root.confirmQuitDaemon() }
            DaemonDownView {}
        }
    }

    ConfirmDialog {
        id: quitDaemonDialog
        title: "退出守护进程?"
        text: "hx-webxd 退出后不会被自动拉起, 直到你再次启动它; 被管的服务和应用照常运行, 但崩溃不再有人拉起"
        confirmText: "退出守护进程"
        danger: true
        onAccepted: backend.quitDaemon()
    }

    LogsDialog { id: logs }
}
