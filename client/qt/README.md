# hx-webx-client

hx-webxd 的 Qt6 桌面客户端: 常驻托盘, 一眼看出服务和应用是否正常, 不开窗口也能起停固定的条目。界面全部来自 HX-UI-Qt。
为什么是这个形状见 `.agents/notes/implemented/feature/2027-01-02-qt-tray-client.md`。

## 行为

- 关窗口 (X, Alt+F4, Ctrl+W) 只藏到托盘, 第一次弹一条提示; 没有系统托盘时关窗口就退出
- 托盘「退出」只退界面, 守护进程和被管的服务, 应用不受影响; 「退出守护进程…」在窗口里二次确认后调 `POST /api/daemon/quit`
- 托盘图标: 绿点一切正常, 琥珀点有失败的或固定了却没在跑的, 灰色守护进程不在
- 第一次运行默认开启登录时启动 (`$XDG_CONFIG_HOME/autostart/hx-webx-client.desktop`, 带 `--hidden`), 设置页里关掉后记为你的决定
- 守护进程不在时窗口给出「启动守护进程」(`systemctl --user start hx-webx.socket hx-webxd.service`)

## 连接

依次尝试 `$XDG_RUNTIME_DIR/hx-webx/hx-webxd.sock`, `$XDG_RUNTIME_DIR/hx-webxd.sock` (带 `$XDG_RUNTIME_DIR/hx-webx/token`),
再回环 `127.0.0.1:36100` (带 `$XDG_CONFIG_HOME/hx-webx/agent-token`)。只用某一个:

| 变量 | 作用 |
| --- | --- |
| `HX_WEBX_SOCKET` | 只连这个 Unix socket |
| `HX_WEBX_URL` | 只连这个 TCP 地址 |
| `HX_WEBX_TOKEN_FILE` | 上面两者用的 token 文件 |
| `HX_WEBX_UPDATE_URL` | 自更新读这个假发布 (测试) |

## 构建与测试

需要 Qt 6.8 以上 (Core, Gui, Widgets, Network, Qml, Quick, QuickControls2) 和 CMake 3.21。

```sh
cmake -S client/qt -B build/qt -G Ninja            # 本地 HX-UI-Qt: -DFETCHCONTENT_SOURCE_DIR_HXUIQT=/path/to/HX-UI-Qt
cmake --build build/qt
QT_QPA_PLATFORM=offscreen ctest --test-dir build/qt --output-on-failure
```

截图 (不连守护进程, 读 `tests/fixtures` 里的回包):

```sh
QT_QPA_PLATFORM=offscreen build/qt/hx-webx-client --theme dark --fixture client/qt/tests/fixtures/manager --screenshot shots/dark.png
QT_QPA_PLATFORM=offscreen build/qt/hx-webx-client --fixture-down --screenshot shots/down.png   # 守护进程不在
```

`--page services|groups|apps|events|settings` 选页, `--size WxH` 定窗口大小。

## 打包与发布

`packaging/build-appimage.sh` 出 `dist/HX-Webx-<version>-x86_64.AppImage` 和 `SHA256SUMS` (工具版本和 sha256 在 `packaging/bundle.lock`)。
推 `client-v<version>` tag (版本等于 `CMakeLists.txt` 的 `project(VERSION)`) 时 `.github/workflows/client.yml` 构建并发布, 不标 latest;
客户端的自更新 (HX-UI-Qt HxUpdater) 只看 `client-v*` 发布, 校验 SHA256SUMS, 换掉 AppImage 后重启界面。
