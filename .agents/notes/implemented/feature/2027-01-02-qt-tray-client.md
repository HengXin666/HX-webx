# Agent Note: Qt6 托盘客户端 hx-webx-client: 只用 HX-UI-Qt, 关窗藏托盘, 退出只退界面, 退出守护单独确认

Status: implemented

## Problem

#47 把 HX-webx 拆成守护进程 hx-webxd 加几个前端, 第 7 项是桌面客户端。主人的要求: 常驻托盘, 关窗口不退出程序;
「退出」只退界面, 另有一项「退出守护进程」且要二次确认; 轻量。此前桌面上看服务状态只能开浏览器进 Web 面板,
没有 "一眼看出哪里挂了" 的地方, 也没法不开窗口就起停固定的服务和应用。

## Decision

1. **`client/qt/` 一个 Qt Quick 程序, 界面只用 HX-UI-Qt** (`HxUi`, FetchContent 钉 tag `v0.23.0`, `client/qt/CMakeLists.txt`):
   AppWindow, Sidebar, Page, Card, Badge, EmptyState, ConfirmDialog, CodeEditor (日志), UpdateBanner / UpdateStatus。结构照 hx-pxy 的 `client/qt`:
   不含 QML 的 `hxwebx_core` 静态库 (传输, SSE, 解析, 托盘状态, 设置) 给单测链接, 程序本体只有 main, 托盘和截图。
2. **连接顺序** (`src/api/endpoint.cpp`): `$XDG_RUNTIME_DIR/hx-webx/hx-webxd.sock` (serve 的默认), `$XDG_RUNTIME_DIR/hx-webxd.sock`
   (socket 单元持有的那个), 最后回环 `127.0.0.1:36100`。Unix socket 上的 HTTP 走 Qt 6.8 的 `QNetworkRequest::FullLocalServerNameAttribute`, URL 必须是 `unix+http://localhost/...`
   (写 `http://` 时 Qt 忽略这个属性去连 TCP), 不自己写 HTTP。socket 带桌面 token (`$XDG_RUNTIME_DIR/hx-webx/token`), TCP 带 agent token (`$XDG_CONFIG_HOME/hx-webx/agent-token`);
   同 uid 本来就免认证, token 是给看不到 `SO_PEERCRED` 的情形。每次探测都重读 token 文件 (守护进程每次启动换桌面 token), 401 时再读一次才判失败。
   `HX_WEBX_SOCKET` / `HX_WEBX_URL` / `HX_WEBX_TOKEN_FILE` 指定唯一的一个。
3. **实时** (`src/core/backend.cpp`): 连上后读 `/api/snapshot`, `/api/apps`, `/api/ops/events`, 然后跟 `/api/stream`;
   `event: snapshot` 重读快照, `event: ops` 插到事件列表最前 (留 200 条) 并 300 ms 防抖重读应用 (应用的 unit 变化不进快照 ETag)。
   流断了或探测失败按 0.5 s 起翻倍到 30 s 重连, 成功后清零; 不轮询。
4. **托盘** (`src/tray/`): 图标是应用标志加状态点 (绿: 一切正常, 琥珀: 有东西要看, 灰且标志变灰: 守护进程不在)。
   "要看" 的判据只在 `tray::reduce` (`src/core/tray_state.cpp`) 一处: 失败或降级的服务和应用, 以及固定了却不在线 / 没在跑的; 没固定且主动停掉的不算。
   菜单: 状态行, 守护进程不在时「启动守护进程」, 固定的服务和应用各一个子菜单 (打开 / 启动 / 停止), 打开主窗口, 退出, 退出守护进程…。
   菜单打开时不重建, 关上后补。
5. **关窗 = 藏到托盘**: X, Alt+F4, Ctrl+W 都只藏窗口 (`AppWindow.closeHides`, Main.qml 的 Shortcut), 第一次发一条托盘通知并记在
   `$XDG_CONFIG_HOME/HX/hx-webx-client.conf` 的 `ui/trayHintShown`。没有系统托盘时藏起来就回不来, 所以关窗口等于退出 (`tray::onWindowClosed`)。
   `--hidden` 只在有托盘时生效。
6. **退出只退界面**: 托盘「退出」只结束客户端, 不碰守护进程和被管的进程。「退出守护进程…」先把窗口叫出来弹 HX-UI 的 ConfirmDialog, 确认后
   `POST /api/daemon/quit` (契约由 PR 4 提供; 老版本答 404, 界面说清楚不支持)。退出成功后客户端不再自动重连: socket 激活下一次探测就会把守护进程拉起来,
   等于没退; 只有用户点「启动守护进程」或「重新连接」才再探测。
7. **守护进程不在**: 页面换成说明加「启动守护进程」(`systemctl --user start hx-webx.socket hx-webxd.service`) 和「重新连接」, 设置页照常能进。
8. **打开服务默认直连**, 用服务自己的地址 (回环一律写成 localhost), 与 .agents/notes/implemented/bug-fix/2026-10-05-open-must-target-direct-url.md 一致;
   经 `/proxy` 打开是并列的次入口。
9. **应用的更新与回滚按字段出现**: 应用行带 `latest` 才显示 "有更新" 标记和更新按钮, 带 `previous` 才显示回滚, 调 `POST /api/apps/:id/update|rollback`;
   这些字段由 Web 控制台的应用管理接口 (PR 5) 发布, 之前的守护进程不带, 按钮就不出现。
10. **登录自启默认开**: 第一次运行 (配置里没有 `autostart/decided`) 写 `$XDG_CONFIG_HOME/autostart/hx-webx-client.desktop` (`Exec=... --hidden`, AppImage 写 `$APPIMAGE`);
    设置页开关的开或关都记为用户的决定, 之后不再默认打开。
11. **自更新**: HX-UI-Qt 的 HxUpdater 看 HX-webx 的 `client-v*` 发布, 资产 `HX-Webx-{version}-{arch}.AppImage`, 校验 SHA256SUMS; `handleRestart` 关掉,
    先释放单实例 socket 再启动新文件; `guardStartup` / `confirmSwap` 让起不来的新版本自动回到旧文件。只换界面, 守护进程不动。
12. **打包**: `client/qt/packaging/build-appimage.sh` 用钉死 sha256 的 linuxdeploy + plugin-qt + appimagetool, 照 hx-pxy 的脚本, 补上 wayland 的 shell 集成;
    `.github/workflows/client.yml` 在动到 `client/qt` 的 PR 上跑单测, 在 `client-v*` tag 上出 x86_64 AppImage 和发布 (不标 latest)。

## Consequences

- 客户端不带守护进程; hx-webxd 仍由安装脚本 (PR 4) 管, 客户端只会请 systemd 把它起来
- 一台机器只有一个实例 (`QLocalServer` `hx-webx-client-<uid>`); 再启动一次只是把窗口叫出来
- 托盘菜单只放固定的条目, 其余要开窗口; 固定是守护进程里的 `pinned`, 客户端不另存一份
- 托盘图标颜色取 HX-UI 深色主题的 success / warning 值, 浅色面板上对比略低
- 单测 (QtTest, offscreen) 覆盖解析, SSE 分帧, 托盘判据, 关窗规则, 退避, 端点顺序, 以及对着 Unix socket 上的假守护进程走一遍 token, 流, 动作和重连

## Alternatives considered

- **什么都不做, 继续用浏览器里的 Web 面板**: 零代码, Web 控制台 (PR 5) 本来就在。但浏览器标签关了就什么都看不到, 没有托盘状态, 起停固定的服务要先开面板找到它,
  主人明确要常驻托盘
- **复用 hx-pxy 的客户端, 加一个 webx 页**: 一个进程, 少一个托盘图标。但两个产品的生命周期不同 (hx-pxy 的客户端拥有并会停掉它的守护进程, 这里退出只退界面),
  发布节奏也不同, 绑在一起一边出问题另一边跟着停
- **Web view 包一层 Web 控制台 (QtWebEngine)**: 界面只写一遍。但 QtWebEngine 一个进程常驻 100 MB 以上, 违背轻量; 托盘菜单和状态仍要原生写, 只省下窗口
- **只做 Plasma 小部件 (PR 8)**: 面板里最省资源。但只在 KDE 上有, 没有完整窗口 (日志, 事件, 设置), 也没法自更新; 小部件和客户端并存, 各做各擅长的
- **Qt Widgets 写界面**: 依赖少一些。但 HX 桌面应用统一用 HX-UI-Qt (QML), 用 Widgets 就得另做一套主题和组件, 与规则 "缺组件先进库" 相反
- **自己在 QLocalSocket 上写 HTTP**: 不依赖 Qt 6.8。但 SSE, keep-alive, 超时都得重写; 6.8 是 HX-UI-Qt 本来的下限
- **轮询 `/api/snapshot` (带 ETag)**: 实现更简单。但空闲时也一直发请求; 守护进程有订阅者才重算快照, 推送更省
- **退出守护进程后照常重连**: 状态一致。但 socket 激活会被重连拉起, "退出" 形同虚设
