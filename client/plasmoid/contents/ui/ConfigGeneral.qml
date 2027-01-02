import QtQuick
import QtQuick.Controls as QQC2
import org.kde.kirigami as Kirigami

Kirigami.FormLayout {
    property alias cfg_baseUrl: baseUrl.text
    property alias cfg_startCommand: startCommand.text
    property alias cfg_pinnedOnly: pinnedOnly.checked

    QQC2.TextField { id: baseUrl; Kirigami.FormData.label: "hx-webxd 地址:"; placeholderText: "http://127.0.0.1:36100" }
    QQC2.TextField { id: startCommand; Kirigami.FormData.label: "启动守护进程的命令:" }
    QQC2.CheckBox { id: pinnedOnly; Kirigami.FormData.label: "默认只显示固定项:" }
}
