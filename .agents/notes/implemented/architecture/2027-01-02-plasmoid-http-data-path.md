# Agent Note: Plasma 小部件直接用 QML XMLHttpRequest 读 hx-webxd 的回环端口, 不加 D-Bus 接口

Status: implemented

## Problem

#47 要一个 KDE Plasma 6 面板小部件 (`client/plasmoid/`, id `org.hx.webx`) 取代主人现在用的应用面板: 看固定 / 全部的 HX 应用和 Web 服务的状态,
一键打开, 起停, 重启; 面板图标上的角标表示 全部正常 / 有东西挂了 / 守护进程没在跑; 守护进程没在跑时能一键启动它。
#47 的计划里写了给守护进程加 D-Bus `org.hx.Webx1` 供小部件用。主人要的是快和轻: 代码少, 常驻占用低。
要定的是小部件从哪条路拿数据和下命令。

## Decision

1. **数据路径是 QML 自带的 `XMLHttpRequest` 打 `127.0.0.1` 的 TCP 端口** (默认 `http://127.0.0.1:36000`, 小部件设置里可改), 用已有的 `/api`:
   - 状态: `GET /api/snapshot` 带 `If-None-Match`, 没变时是 304, 没有正文; 应用不在快照里, 另读 `GET /api/apps`
   - 命令: 服务 `POST /api/services/<name>/start|stop`, 服务没有 restart 路由, 小部件先 stop 再 start; 应用 `POST /api/apps/<id>/start|stop|restart`
   - 打开: 服务打开 `protocol://host:port/path` (`0.0.0.0` 换成 `127.0.0.1`); 有 `url` 的应用打开 url, 没有的就启动它
2. **通常不需要令牌**: hx-webxd 把同一 uid 的回环对端当作已认证 (`internal/api/guard.go` 的 `PeerContext`, `viaLocal`), plasmashell 就是主人自己的进程。
   只有收到 401 时, 才经 Plasma 的 executable 数据引擎 (`P5Support.DataSource`, 和 hx-pxy 小部件一样) 读一次桌面令牌
   `$XDG_RUNTIME_DIR/hx-webx/token`, 没有再读 `$XDG_CONFIG_HOME/hx-webx/agent-token`, 之后带 `Authorization: Bearer`。令牌不写日志。
3. **轮询而不是 SSE**: 展开时 3 秒一次, 收起时 15 秒一次, 每次一个快照请求 (多半是 304) 加一个应用列表请求。
4. **角标**: 守护进程连不上为红; 快照的 `attention.total` 加上 `status.active == failed` 的应用数大于 0 为琥珀; 否则为绿。
   被用户停掉的 (`stopped`) 不算异常。
5. **启动守护进程**: 连不上时显示 "hx-webxd 没有运行" 和启动按钮, 按钮经 executable 引擎跑设置里的命令, 默认 `systemctl --user start hx-webxd.service` (PR 4 的 unit 名)。
6. **安装**: `client/plasmoid/install.sh` 用 `kpackagetool6` 装到用户目录 (已装则升级), 不要 root。

## Consequences

- 守护进程一行不改, 小部件只有 QML 和一个安装脚本, 没有新依赖, 没有新的线上契约
- 只能连 TCP: 守护进程若只开 Unix socket (不带 `--listen`), 小部件连不上; 端口要和主人的 `--listen` / socket unit 一致, 不同就在设置里改
- 收起时状态最多晚 15 秒; 角标不是实时的
- 服务的 "重启" 是两个请求, 中间若 stop 失败, start 仍会尝试, 错误显示最后一个
- 小部件自己的占用只有一个定时器和两个小请求; 快照没变时守护进程也只算一次哈希

## Alternatives considered

- **do nothing / 继续用现在的应用面板**: 零成本, 主人已经习惯。但它不知道 hx-webxd 的服务和熔断状态, 也不能起停 Web 服务, 这正是 #47 要替换它的原因。
- **复用 hx-pxy 小部件的写法但读令牌文件再请求 (每次都带令牌)**: 和 hx-pxy 一致, 不依赖对端 uid 判定。但 hx-webxd 已经信任同 uid 回环连接,
  每次都先跑一个 shell 读文件是多余的进程和代码; 这里保留为 401 时的后备, 守护进程哪天收紧本地信任也照样能连。
- **D-Bus `org.hx.Webx1` (godbus)**: 最强的理由是 D-Bus 是桌面的原生通道, 有信号可推送变化, 不依赖端口, 灵动岛也能复用, 且会话总线天然只属于本用户。
  但要给守护进程加一个依赖 (godbus) 和一份要长期兼容的第二套接口 (方法, 属性, 信号都要和 `/api` 同步), QML 侧也没有内置 D-Bus 客户端,
  还得靠 executable 引擎跑 `busctl`/`qdbus` 或写 C++ 插件; 推送带来的只是把 15 秒的滞后降到即时, 面板图标用不着。等灵动岛真要订阅时再单独决定。
- **订阅 SSE `/api/stream`**: 变化即时, 没有轮询。但 QML 的 `XMLHttpRequest` 对长连接流式读取不可靠 (要靠 `LOADING` 状态反复解析越来越长的 `responseText`),
  断线重连也要自己写; 小部件常驻面板, 一条一直开着的连接比隔 15 秒一个 304 更占资源。
- **给快照加上应用以省掉第二个请求**: 少一个请求, 角标一次算完。但要改守护进程的快照形状, 且应用状态带内存, CPU 这类每次都变的字段, 会让 ETag 总是变, 304 就失效了。
