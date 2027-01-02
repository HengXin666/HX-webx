// The last lines of a service's or an app's journal
import QtQuick
import QtQuick.Layouts
import HxUi

Dialog {
    id: dlg
    dialogWidth: 760
    iconName: "file-text"
    function show(t, text) {
        title = t
        viewer.text = text
        open()
    }
    CodeEditor {
        id: viewer
        readOnly: true
        Layout.fillWidth: true
        Layout.preferredHeight: 420
    }
    buttons: [ Button { text: "关闭"; onClicked: dlg.close() } ]
}
