// A row's status pill: ok 运行中, busy 启动中, warn 失败 / 降级, idle 已停止, down 离线
import QtQuick
import HxUi

Badge {
    property string health: "down"
    dot: true
    tone: health === "ok" ? "success" : health === "busy" ? "info" : health === "warn" ? "danger" : "neutral"
}
