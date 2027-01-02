# Agent Note: hx-webxd 自己的生命周期归 systemd --user: socket 激活, watchdog, 退避后进安全模式, 可回滚的换版

Status: implemented

## Problem

#47 机主的硬要求: hx-webxd 崩溃或卡死后一定回来, 除非用户明确选了 "退出守护进程"; 反复崩溃时退避, 不把机器搞得更糟 (安全模式, 坏版本自动回滚);
换版无损: 换版期间不拒绝连接, 它管的进程不动。被管的服务和应用已经各在自己的 transient unit 里 (见 .agents/notes/implemented/architecture/2027-01-02-units-own-managed-processes.md),
守护进程死活不影响它们; 缺的是守护进程自己的 unit, 安装布局, 换版和回滚。

## Decision

1. **布局** (`internal/lifecycle/paths.go`): 程序 `~/.local/lib/hx-webx/versions/<版本>/hx-webxd` 和面板 `versions/<版本>/web/` (unit 总是传 `--web-root <root>/current/web`, 没有面板时守护进程只记警告), `current` 和 `previous` 是指向 `versions/<版本>` 的相对软链;
   数据 `$XDG_DATA_HOME/hx-webx`, 退出标记, 换版记录和生命周期事件暂存在 `$XDG_STATE_HOME/hx-webx`, unit 在 `$XDG_CONFIG_HOME/systemd/user`。家目录根下不写任何东西
2. **四个 unit 由二进制自己渲染** (`hx-webxd unit-files`, `internal/lifecycle/unitfiles.go`, 金样 `internal/lifecycle/testdata/units.golden`), install.sh 写入, 只在内容变了时 `daemon-reload` 一次:
   - `hx-webx.socket` 持有 `127.0.0.1:36100` 和 `%t/hx-webxd.sock`; 守护进程重启或换版时监听 fd 一直在 systemd 手里, 新连接在 backlog 里排队而不是被拒
   - `hx-webxd.service`: `Type=notify` (自己实现 sd_notify 的 READY=1, STATUS=, WATCHDOG=1, STOPPING=1, `internal/sd`), `WatchdogSec=20s`, `TimeoutAbortSec=10s` (SIGSTOP 也能被 SIGKILL 收掉),
     `Restart=on-failure` + `RestartMode=direct` + `RestartSec=1s RestartSteps=4 RestartMaxDelaySec=20s`, `StartLimitIntervalSec=180 StartLimitBurst=6`, `OnFailure=hx-webxd-recover.service hx-webxd-safe.service`,
     `MemoryHigh=192M MemoryMax=256M`, `OOMScoreAdjust=-100` (用户管理器会把它抬到自己的下限, Arch 上是 100), `Slice=hx-webx.slice`。`RestartMode=direct` 让自动重启不经过 failed, 所以 OnFailure 只在放弃重启时触发
   - `hx-webxd-safe.service`: `serve --safe-mode`, `Conflicts=` 正常 unit 和 socket, 自己绑定端口; 启动正常 unit 或 socket 就结束安全模式
   - `hx-webxd-recover.service`: oneshot, 用 `previous/hx-webxd recover`; 切换后 15 分钟内守护进程放弃重启, 就把失败算在这次换版头上并回滚, 否则什么都不做, 安全模式接手
3. **socket 激活** (`internal/sd/listen.go`): 读 `LISTEN_PID/LISTEN_FDS/LISTEN_FDNAMES`, 不加依赖; 继承的 TCP 顶替 `--listen`, Unix 顶替 `--socket`, 没继承到的自己绑定 (手动跑 serve 照旧)。
   继承的监听在就绪之后才开始 accept, 所以启动期间的请求等到的是完整 API 而不是 503; 关闭时不删 socket 文件, 那是 socket unit 的
4. **watchdog 只在真活着时喂**: 每 WatchdogSec/2 先 ping 一次库 (单连接被卡住就 ping 不通) 并确认看护者最近一个 WatchdogSec 内 tick 过, 才发 WATCHDOG=1
5. **退出守护进程**: `POST /api/daemon/quit` 或 `hx-webxd quit` 先写 `$XDG_STATE_HOME/hx-webx/stopped`, 再停 socket unit, 守护进程退出 0。
   socket 和两个服务 unit 都带 `ConditionPathExists=!%S/hx-webx/stopped`, 所以重新登录, socket 被连, 手动 start 都不会把它拉回来; `hx-webxd start` 清标记, reset-failed, 再起 socket 和服务
6. **安全模式**: 库只读打开 (复用 `store.OpenReadOnly`, 与 "库比二进制新" 走同一条只读路径), 不接管不启动 unit, 不 sweep; 数据目录锁被别人占着也照样起 (只读);
   连只读都打不开时只答健康检查。每次进入只响一次: 桌面通知 + 事件, 下一个正常就绪的守护进程清掉 `safe-mode` 标记
7. **换版** (`hx-webxd upgrade --from <文件|URL> [--sha256 X]`, `internal/lifecycle/upgrade.go`): 上锁 -> 下载到 `versions/.staging-*` (同一文件系统) 并校验 SHA-256 (没给就读 `<from>.sha256`, 没有就拒绝); 发布包 `.tar.gz` (顶层 `hx-webxd` 和 `web/`) 解开, 只收普通文件和目录, 不许逃出目录, 裸二进制照收
   -> 新二进制的 `version` 和 `check --data-dir` (离线迁移预演) -> 改名成 `versions/<v>` -> `VACUUM INTO` 快照 (`snapshots/pre-upgrade-*`, 与迁移快照分开留 3 份, 崩溃循环里的迁移快照挤不掉它)
   -> 写 `upgrade.json` -> 先 `previous`, 再 `current` 原子切换 (rename 一个新软链) -> 只 `restart --no-block hx-webxd.service` -> 等新的 InvocationID 报 `STATUS=hx-webxd <v> ready`
   -> 观察期 (默认 30s) 内不能重启, 换 PID 或离开 active -> 提交, 只留 current 和 previous 两个版本。任何一步在切换前失败, 什么都没变; 切换后失败就回滚。被管的 unit 从不碰, socket 从不停
8. **回滚** (自动或 `hx-webxd rollback [--restore-db]`): 交换 current 和 previous, 只重启守护进程, 等旧版本就绪。失败版本动过库 schema 时, 回滚写 `restore-pending.json`,
   由旧版守护进程在拿到数据目录锁之后, 开库之前自己把快照放回去 (`lifecycle.ApplyPendingRestore`); 这样 socket 激活的启动永远看不到恢复到一半的库, 回滚期间客户端也还是排队不被拒
9. **事件**: 换版器和安全模式写不了库 (库在守护进程手里, 或只读), 所以每一步追加到 `lifecycle.jsonl`, 守护进程启动时和每 5s 收进事件表 (`lifecycle.*`), 不再发告警;
   回滚和进入安全模式当时就用 notify-send 发一条紧急通知
10. **产物**: `.github/workflows/release.yml` 在 `v*` tag 上构建 linux amd64/arm64 (`CGO_ENABLED=0`, `-X main.version=<tag>`) 和面板, 每个架构一个裸二进制和一个 `hx-webxd_<tag>_linux_<arch>.tar.gz` (二进制 + `web/`), 各带 `.sha256`, 另有 `SHA256SUMS` 和 install.sh, 发 GitHub Release。旧的镜像作业先不动

## Consequences

- 改 unit 文件要 `daemon-reload`, 只有 install.sh 做; 换版器不改 unit 文件, 新版本要新的 unit 内容时重跑 install.sh
- 回滚的快照恢复会丢掉失败版本跑起来之后写的数据 (最多观察期或 15 分钟窗口); 只在 schema 变了时恢复, schema 没变就不动库
- 切换后 15 分钟内任何原因的崩溃循环都会被算成换版失败而回滚; 换来的是崩溃循环的新版不需要人守着
- systemd 的重启计数只在手动 start 时清零, 所以长期运行后每次崩溃的等待停在 20s 上限
- SSE 客户端在换版时断开一次 (`BaseContext` 取消让它们立刻结束而不是拖满 5s 宽限), EventSource 自己重连
- 安全模式要自己抢端口: socket 已停, 安全模式起来前那一两秒连接会被拒; 安全模式是故障态, 可以接受
- 用户管理器不许把 `OOMScoreAdjust` 降到它自己以下, 所以守护进程和被管的进程同为 100; 让被管进程更先被杀要在 transient unit 上调高, 以后做

## Alternatives considered

- **什么都不做, 继续用 Node 容器 + `scripts/guard.sh` 定时器拉起**: 已经在跑, guard 会把容器拉回来。但容器重建断连接 (2026-12-28 断 hxoa 的事故), guard 是分钟级轮询, 没有 watchdog, 没有安全模式; #47 要的正是替换它
- **复用 hx-pxy 的安装器和 `Type=simple` unit**: 现成, 机主熟悉。但它是系统级 (sudo, `/usr/local`), 没有 socket 激活, 换版期间端口没人监听; hx-webx 必须是用户级, 不用 sudo
- **复用 appmgr 的 GitHub 下载与软链切换** (`internal/appmgr/update.go`): 也是下载, 校验, 切软链。但它的方法都挂在 `Manager` 上, 绑着 hxapp 清单和 GitHub Release API; 守护进程换版还要快照, 预演, 等 READY 和回滚, 共享的只有十几行下载代码
- **用 `github.com/coreos/go-systemd`**: 成熟的 sd_notify 和 activation 实现。但两个协议加起来几十行, 多一个依赖换不来什么; 守护进程目前只依赖 sqlite 和 x/crypto
- **换版时 fd 交接 (SCM_RIGHTS, 像 hxoa handoff) 而不是 socket 激活**: 不依赖 systemd 的 socket unit。但要自己写新旧进程握手, 新进程起不来时旧进程还得接回去; systemd 已经替我们拿着 fd, 崩溃和 kill -9 时也一样无损, 交接做不到这点
- **回滚时由换版器停掉守护进程后自己恢复库**: 直观。但 socket 仍在监听, 停掉之后来的连接会把旧版守护进程激活起来, 和恢复抢库 (VM 里实测撞上过); 停 socket 又会拒连接。交给下一个守护进程在锁内恢复, 两个问题都没有
- **OnFailure 只接安全模式, 崩溃循环后的回滚交给换版器的观察期**: 少一个 unit。但观察期结束后或用户 Ctrl+C 掉换版器之后的崩溃循环就没人回滚; recover unit 用上一版的二进制跑, 新版坏到连 CLI 都起不来也能回滚
- **`RestartMode=normal` (默认)**: 少一个需要 systemd 254 的选项。但那样每次自动重启都经过 failed, OnFailure 每崩一次就触发一次, 安全模式会和正常重启抢端口
