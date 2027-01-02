// 服务组: start or stop a group's members in order
import QtQuick
import QtQuick.Layouts
import HxUi

Page {
    id: page
    title: "服务组"
    subtitle: "成员按顺序启动并等就绪, 反序停止"

    EmptyState {
        visible: backend.groups.length === 0
        Layout.fillWidth: true
        iconName: "layers"
        title: "还没有服务组"
        text: "用 POST /api/groups 把一起起停的服务编成组"
    }

    Repeater {
        model: backend.groups
        delegate: Card {
            id: card
            required property var modelData
            readonly property bool busy: backend.pending["group:" + modelData.name] === true
            Layout.fillWidth: true
            title: modelData.title
            subtitle: modelData.runningCount + " / " + modelData.total + " 在运行 · " + modelData.onlineCount + " 在线"
            actions: [
                Spinner { visible: card.busy; running: card.busy; size: 16 },
                Button {
                    size: "sm"; kind: "soft"; iconName: "play"; text: "全部启动"; enabled: !card.busy && !card.modelData.empty
                    onClicked: backend.groupAction(card.modelData.name, "start")
                },
                Button {
                    size: "sm"; iconName: "square"; text: "全部停止"; enabled: !card.busy && card.modelData.runningCount > 0
                    onClicked: backend.groupAction(card.modelData.name, "stop")
                }
            ]
            Flow {
                Layout.fillWidth: true
                spacing: Theme.space2
                Repeater {
                    model: card.modelData.members
                    delegate: Badge {
                        required property string modelData
                        readonly property var svc: backend.services.find(s => s.name === modelData)
                        text: modelData
                        dot: true
                        tone: !svc ? "neutral" : svc.health === "ok" ? "success" : svc.health === "warn" ? "danger" : "neutral"
                    }
                }
            }
        }
    }
}
