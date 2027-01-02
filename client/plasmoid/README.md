# HX-Webx 面板小部件 (KDE Plasma 6)

面板上一个图标, 角标表示 hx-webxd 的状态: 绿 = 全部正常, 琥珀 = 有服务或应用异常, 红 = 守护进程没在运行。
点开是固定 (或全部) 的 Web 服务和 HX 应用: 点一行打开它 (服务开网页, 应用有 url 开 url, 没有就启动), 右侧按钮启动 / 重启 / 停止。
守护进程没在运行时, 点开后有 "启动守护进程" 按钮。

- 安装 / 升级: `client/plasmoid/install.sh` (用户级 `kpackagetool6`, 不要 root), 然后 面板 → 添加小部件 → 搜索 "HX-Webx"。
  升级已在面板上的小部件后, 注销重登 (或重启 plasmashell) 才会载入新版本
- 连接: 默认 `http://127.0.0.1:36100`, 小部件设置里改成 hx-webxd 实际的 `--listen` 地址。守护进程信任同一用户的回环连接,
  所以通常不需要令牌; 收到 401 时读一次 `$XDG_RUNTIME_DIR/hx-webx/token` (没有则读 `$XDG_CONFIG_HOME/hx-webx/agent-token`)
- 刷新: 展开时 3 秒, 收起时 15 秒, 读 `GET /api/snapshot` (ETag, 没变是 304) 和 `GET /api/apps`
- 启动守护进程的命令在设置里, 默认 `systemctl --user start hx-webxd.service`

插件 ID `org.hx.webx`。为什么走 HTTP 而不是 D-Bus: `.agents/notes/implemented/architecture/2027-01-02-plasmoid-http-data-path.md`。
