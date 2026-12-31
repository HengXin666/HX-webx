# Agent Note: 启动器的进程归 systemd --user, webx 只遥控与观察

Status: implemented

## Problem

主人要 webx 同时管 web 服务和 HX- 桌面程序 (多为 `~/Apps/*.AppImage`), 并且严格解耦:

- webx 崩溃, 被关, 重建时, 它启动的东西一个都不能停;
- webx 回来后要接着看护 (重启策略, 健康检查) 和观察 (状态, 日志, 占用), 不能重启它们;
- webx 与被管 APP 的升级要无损: 注册表按版本迁移并备份, 失败能回滚。

旧的服务启动 (`launcher.ts` + `watchdog.ts`) 已经用 `systemd-run --scope` 移出容器 cgroup, 但看护在 webx 自己的
watchdog 里, webx 不在时崩掉的服务没人拉; 日志写 webx 打开的文件; 身份靠 `runtime.json` 里的 pid。
主人机器上 HX-Island, hx-tokeid, hx-pxy-client-daemon 已有自己的 user unit, HX-Top, BotArk 等从开始菜单起在
`app-<desktopId>@<hash>.service` 里, 旧模型一个都不认识。

## Decision

1. **进程只归 systemd --user**。`AppSpec.runner` 是判别联合 (server/src/apps/types.ts):
   - `transient`: `systemd-run --user --unit=hx-app-<id>.service --slice=app-hx.slice -p Type=exec -p Restart=<policy>`
     建临时 **service** (不是 scope), 崩溃由 systemd 按 `Restart=` 与 `StartLimit*` 重启, webx 不在也照样;
     输出直进 journald, 没有 webx 持有的管道或文件; 不用 PR_SET_PDEATHSIG;
   - `unit`: 已安装的 user unit, webx 只 `start` / `stop` / `restart`, 不改 unit 文件, 不 `daemon-reload`。
2. **身份在 unit 名里, webx 内存不存孩子**。状态, 主 pid, 重启次数, 内存, CPU 全部来自一次
   `systemctl --user show 'hx-app-*' 'app-*' <unit runners...>` (server/src/apps/units.ts), 并发调用共用一次;
   日志来自 `journalctl --user -u`。`desktopId` 相同的开始菜单实例 (`app-<desktopId>@*.service`, `app-<desktopId>-<n>.scope`)
   算作同一个 APP 在跑: 显示, 能停, 不会再起第二份。
3. **接管规则** (server/src/apps/control.ts `boot`), 幂等:
   - 活着的 unit 直接接管, 只记 `adoptedAt`; 同一次宿主开机内, webx 启动时从不 start, stop, restart 任何东西;
   - 宿主新开机 (`/proc/sys/kernel/random/boot_id` 与 `launcher-state.json` 记的不同) 才拉起 `autostart` 的 APP;
     桌面 APP 等 `graphical-session.target` active 再起, 最多等 10 分钟;
   - 有 unit 没声明的 `hx-app-*` 列为孤儿, 不杀。
4. **健康看护要 webx 在**: 有 `health.url` 的 APP 每个巡检周期探一次, 运行满 30s 后连续 3 次失败才 `restart`, 之后冷却 60s。
   进程退出的重启永远是 systemd 的事, 不靠 webx。
5. **声明落盘** `data/apps.json` `{ schemaVersion, apps, rejected? }` (server/src/apps/registry.ts):
   旧版本先复制成 `apps.json.bak-v<N>` 再逐级迁移 (加载器与 groups/reminders 共用, `server/src/versionedJson.ts`); 比本版新的或读不懂的文件只读运行, 绝不写回;
   解析不了的条目原样留在 `rejected` 里; 写入是 tmp + fsync + rename。
6. **改了声明, 跑着的 unit 不动**: transient unit 带 `HX_APP_SPEC=<hash>` 环境变量, 与当前声明不同时标 `stale`,
   用户点重启时 stop 再按新声明建 unit。
7. 所有 systemd 调用经 `hostExec` (容器里 nsenter + setpriv 落到宿主用户, 宿主上直接 exec), 不走登录 shell, 一次调用一次 exec。

## Consequences

- `docker kill hx-webx`, 重建, 升级, 被管 APP 都不受影响; CI 的 server/test/apps-systemd.test.mjs 在真 systemd --user 上
  SIGKILL webx, 断言进程还在, webx 不在时崩溃被 systemd 拉回, 新 webx 接管且不重启。
- webx 不在的期间没有健康检查; 进程挂死但不退出要等 webx 回来才处理。
- 依赖宿主用户的 systemd manager 与 user bus (无图形登录要 linger); 不可用时启动器只读, 面板写明原因。
- 每次巡检一到两个短命令 (show, 偶尔一次 graphical-session 判断), 开销是一个进程的 fork/exec。
- 旧的 web 服务启动 (`hxwebx-*.scope` + watchdog) 仍在, 迁移见 docs/LAUNCHER.md 的升级一节。

## Alternatives considered

- **什么都不做, 继续用 scope + webx watchdog**: 已经能活过 webx 重建, 零新代码。但 webx 不在时没人重启崩溃的服务,
  日志依赖 webx 打开的文件, 也不认识桌面 APP 和已有 unit; 主人的第 2 条要求 (不在也看护) 做不到。
- **webx 自己当父进程 (child_process + 监督树)**: 实现最直接, 状态都在内存里。但 webx 一死全部跟着死或成为孤儿,
  正是第 1 条要禁止的。
- **为每个 APP 写持久 unit 文件到 `~/.config/systemd/user`**: 重启后还在, 可以 `systemctl enable`。但写文件后要 `daemon-reload`,
  那是会话基础设施, 安全红线不许 Agent 和面板去动; transient unit 不需要 reload, 宿主重启后的自启由 boot_id 判断补上。
- **用 D-Bus 直接订阅 systemd 的 PropertiesChanged**: 事件驱动, 不用轮询。但容器里的 root 连不上用户 bus (认证按 uid),
  要再引入 D-Bus 客户端依赖; 一次批量 `show` 每次只多一个短命令, 足够。
- **每个 APP 一个 docker 容器**: 隔离最好。但桌面 APP 要显示, 输入法, 托盘, 服务依赖宿主工具链, 不现实。
