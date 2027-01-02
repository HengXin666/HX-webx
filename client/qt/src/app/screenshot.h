// --screenshot: render the window once it settled, save it as PNG and quit (offscreen in CI and the sandbox)
#pragma once
#include <QString>

class QQuickWindow;

namespace shot {
// Waits delayMs for bindings and images, grabs, writes path; quits the application with 0, or 1 on failure
void captureAndQuit(QQuickWindow *window, const QString &path, int delayMs = 900);
}  // namespace shot
