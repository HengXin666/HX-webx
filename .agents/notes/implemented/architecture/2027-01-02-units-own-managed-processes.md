# Agent Note: hx-webxd 的服务和应用各归一个 transient systemd --user unit, 崩溃由 systemd 重启, 守护进程只记账和熔断

Status: implemented

## Problem

#47 要 hx-webxd 管两类东西 (Web 服务, HX-* 桌面应用), 并且守护进程崩溃, 升级或被停时, 它管的进程一个都不能停, 两类之间也要隔离。
Node 版已经分两半做到了一部分: 启动器的应用归 `hx-app-<id>.service` (见 .agents/notes/implemented/architecture/2027-01-01-launcher-units-own-processes.md),
面板服务归 `hx-app-svc-<name>.service` 且 `Restart=on-failure` (见 .agents/notes/implemented/feature/2027-01-01-service-restarts-by-systemd.md),
但熔断还在 Node 的 watchdog 里, 靠 `runtime.json` 的 pid 跟随 systemd, 两类东西在同一个 `app-hx.slice`, 没有资源上限。
Go 守护进程要把这套做成一个驱动, 两个看护者, 并把 "谁重启, 谁放弃" 说清楚。

## Decision

1. **只有 `internal/units` 和 systemd 说话**。`units.Driver` 是全部操作 (Version, Show, StartTransient, Start, Stop, Restart, Kill,
   ResetFailed, Journal); 实现 `units.Systemd` 每次一个短命令 (`systemctl --user`, `systemd-run --user`, `journalctl --user`),
   状态只解析 `systemctl show --timestamp=unix -p ...` 的 key=value。测试用 `unitstest.Fake`。不用 D-Bus 库。
2. **命名与 slice**: 服务 `hx-svc-<name>.service` 在 `hx-webx-svc.slice`, 应用 `hx-app-<id>.service` (或 runner=unit 的已安装 unit) 在 `hx-webx-app.slice`;
   按 systemd 的横线层级两者都在 `hx-webx.slice` 下 (它自己又在 `hx.slice` 下, cgroup 是 `hx.slice/hx-webx.slice/hx-webx-svc.slice/...`), 守护进程自己的 unit 以后也放这里。接管时服务也认旧名 `hx-app-svc-<name>.service`,
   应用名与 Node 启动器相同, 所以切换时正在跑的进程按名字直接接管; 旧名的服务在下一次用户重启时换到新名。
3. **transient unit, 不写 unit 文件**。每次启动 `systemd-run --user --unit=... --slice=...`:
   - 守护进程死了, 停了, 升级了, unit 照旧跑: 它属于用户的 systemd, 不是守护进程的孩子, 输出进 journald
   - `Type=exec`, `KillMode=control-group` (停就停整棵进程树), `TimeoutStopSec` 取 `stopTimeoutMs` (默认 5s), `WorkingDirectory`, `--setenv` 带 `PORT`, `env`, `HX_WEBX_SERVICE`
   - `preStart` 是 `ExecStartPre=:/bin/bash -lc 'cd <workdir> && <preStart>'` (`:` 关掉 systemd 的 `$` 展开, 交给 bash), `TimeoutStartSec=600s`
   - 服务带 `RemainAfterExit=yes`, fork 到后台后退出 0 的命令保留 cgroup, 与 Node 一致
   - `HX_WEBX_SPEC=<hash>` 记下 unit 是按哪份声明建的, 声明改了就显示 `stale`; 用户重启时 stop 后按新声明重建, 改动总能生效
   - 开机或登录后的自启不靠 unit 文件, 由守护进程自己的 unit (PR 4) 启动后负责; 守护进程起不来时常驻项也不会起来, 这是取舍
4. **slice 是文件**: `$XDG_CONFIG_HOME/systemd/user/hx-webx{,-svc,-app}.slice`, 内容不同才重写 (units.DefaultSlices):
   服务 `CPUWeight=80 MemoryHigh=50% MemoryMax=60% TasksMax=4096`, 应用 `CPUWeight=100 MemoryHigh=60% MemoryMax=70% TasksMax=8192`, `hx-webx.slice` 不设硬上限。
   主人在 `<slice>.d/*.conf` 里覆盖。守护进程从不 `daemon-reload`: 还没被用过的 slice 首次引用时读文件; 已加载的 slice 改了默认值, 下次登录生效。
5. **崩溃由 systemd 重启** (supervise.backoff): 非常驻 `Restart=on-failure RestartSec=2s RestartSteps=3 RestartMaxDelaySec=30s StartLimitIntervalSec=120s StartLimitBurst=6`,
   比守护进程的熔断宽, 只在守护进程不在时由 systemd 自己放弃; 常驻 `RestartSteps=6 RestartMaxDelaySec=300s StartLimitIntervalSec=0`, systemd 永不放弃。
   systemd 254 以下不认 `RestartSteps`, 改用固定 `RestartSec`。应用沿用声明里的 `restart` 和 `restartSec`。
6. **守护进程只记账** (supervise.Supervisor.Tick, 每 2s 每类一次 `systemctl show`): 崩溃数是 `NRestarts` 加上 "失败或 auto-restart 中" 的增长,
   每次写 `<kind>.crashed` 事件进事件表; 熔断 (supervise.Policy, 数字与 Node 的 watchdog 相同):
   - 60s 内 3 次崩溃开闸。非常驻: 停掉 unit 让 systemd 不再重启, 冷却 30s 后守护进程重建它; 中间没有稳定运行又开闸一次, 就停用 (`<kind>.auto_disabled`, error 级, 是告警), 等用户手动启动
   - 常驻: 不停 unit, 由 systemd 按自己的退避继续拉, 守护进程记 30s, 1m, 2m, 5m 的冷却, 期间不再逐条记崩溃; systemd 放弃了 (已安装 unit 自己的上限) 就在冷却后启动它; 永不停用
   - 稳定运行 60s 清零连续开闸数
   - 用户启动时等就绪: 在 `Restart=` 下崩溃的 unit 不会显示 `failed`, 而是停在 `activating/auto-restart`; 所以启动后的崩溃 (`Exits()` 超过启动前的基线) 就让启动报错并写 `start_failed`, unit 留给 systemd 和熔断处理
   - 用户停止或杀死的 (`Intent=stopped`) 从不被拉起, 崩溃也不计
7. **接管只读**: 守护进程启动时 `Adopt` 对每个条目 show 一次, 活着的 unit 记下 PID 和崩溃基线, 从不 start, stop, restart;
   意图和熔断状态存在库里 (`unit_state` 表, schema v2), 所以重启守护进程不会忘掉 "用户停了它" 或冷却到期时间。
8. **隔离**: 服务和应用各一个 Supervisor, 各自的 slice, 记录和事件类型; 每个条目一把锁, Tick 遇到正在执行用户操作的条目就跳过, 一个 unit 的 stop 失败或崩溃循环不影响别的条目。
9. **组**: 按成员顺序逐个启动, 每个等端口就绪 (127.0.0.1 和 ::1 都试, `readyTimeoutMs` 默认 8s) 再起下一个; 失败的成员报告后继续; 停止按反序。
10. 在 HTTP API 落地前, `serve` 在回环地址上提供临时的 `GET /units`, `POST /units/{service|app}/{key}/{start|stop|restart|kill}`, `POST /groups/{name}/{start|stop}`, `GET /events`,
    路径不是契约。`serve --no-units` 只开库不碰 unit。

## Consequences

- `kill -9` 守护进程, 停掉它, 换版本, 被管进程都不受影响; 守护进程不在时崩溃照样被 systemd 拉回, 它回来后只接管
- 守护进程不在的期间不熔断, 非常驻 unit 最多被 systemd 在 2 分钟内拉 6 次后放弃
- `preStart` 在每次自动重启前也会跑; 开闸停止前最多跑 3 次左右
- 依赖用户的 systemd manager (无图形登录要 linger); 不可用时 `/health/ready` 的 `units` 写明原因, 守护进程只提供库
- 桌面应用的图形环境来自用户 manager 的环境 (Plasma 会 import), 守护进程不转发 `DISPLAY` / `WAYLAND_DISPLAY`
- OOM: 非特权的用户 unit 只能调高 `OOMScoreAdjust`。PR 4 给守护进程的 unit 保持 manager 的默认值, 其余由 slice 的 `MemoryHigh/MemoryMax` 在进程间先分出胜负, 轮不到内核 OOM 挑守护进程

## Verified on real systemd

2027-01-02 在测试虚拟机 hx-agent-test-1 (Arch, systemd 262, 用户会话) 上用真 `hx-webxd` 跑过, 全部通过:
两个服务和一个应用各在 `hx-svc-*` / `hx-app-*`, slice 正确; `kill -9` 守护进程与换二进制升级后 MainPID, NRestarts 不变, HTTP 照常;
守护进程不在时 systemd 自己拉起被杀的应用, 回来后只接管; 崩溃循环的服务 60s 内 3 次开闸, 冷却 30s, 第二次开闸停用, 其余 unit PID 不变;
用户停止的服务重启守护进程后不被拉起; 组按序启动 (等端口), 反序停止。
`RestartSteps` / `RestartMaxDelaySec` 作为 transient 属性被接受; `preStart` 和 `startCommand` 里的 `%` 与 shell 变量原样到 bash;
新写的 slice 文件首次使用时直接加载 (`NeedDaemonReload=no`), 没有 `daemon-reload`。
只有一处和假驱动不同: 启动一个崩溃循环的服务原来返回成功 (`ready:false`, PID 0), 已改为报 "crashed during start" (Decision 6 最后一条)。

## Alternatives considered

- **什么都不做, 复用 Node 的 launcher + watchdog**: 已经在主人机器上跑, 有 CI 的真 systemd 测试。但 #47 的目标就是替掉跑在特权容器里的 Node 服务端;
  它的服务看护靠 `runtime.json` 里的 pid 跟随 systemd, 两类东西共用一个没有上限的 slice, 熔断和 unit 状态分在两套代码里
- **生成 unit 文件到 `$XDG_CONFIG_HOME/systemd/user`**: 能 `enable`, 开机或登录时不要守护进程也能起来, 改 unit 用 drop-in。
  但每次新建或修改都要 `daemon-reload` 才生效, 而 reload 用户 systemd 是主人的安全红线明令不碰的会话基础设施;
  不 reload 的话已加载 unit 的修改 (`NeedDaemonReload=yes`) 只能等下次登录, 用户改了命令点重启却跑旧命令
- **transient 与文件混用 (跑时 transient, 自启用文件)**: 同名 unit 有文件时 systemd-run 拒绝建 transient, 换名又破坏 "身份在 unit 名里"
- **守护进程自己当父进程加监督树**: 最直接, 状态都在内存。但守护进程一死全部跟着死, 正是要禁止的
- **D-Bus 客户端订阅 PropertiesChanged**: 事件驱动不轮询。但要引入 D-Bus 依赖, 断线重连和认证都要自己处理; 每 2s 每类一次 show 是一个短命令, 足够
- **熔断完全交给 systemd 的 StartLimit**: 少一套逻辑, 守护进程不在也一致。但 "冷却后再试, 连续两次才停用并告警", "常驻永不放弃但要告警", 事件流都不是 StartLimit 能表达的
- **`systemctl set-property` 设 slice 上限, 不写文件**: 即时生效也不用 reload。但 `--runtime` 会盖过主人写的 drop-in, 不带 `--runtime` 又把值写进 `user.control`, 两个地方都有值时谁说了算更难讲清
