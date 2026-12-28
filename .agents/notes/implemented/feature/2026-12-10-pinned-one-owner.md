# Agent Note: 常驻 (pinned) 是唯一的拉起开关, 看护是唯一的拉起方

Status: implemented

## Problem

开机时有三套机制抢同一件事: 自启组 (groups.json 的 autostart), 自启计划 (autostart-plan.json),
以及看护对 `bootRecoveredAt` 记录的"开机恢复"。实机事件流 (12-10 12:26) 显示看护先把 9 个进程拉起,
12s 后自启编排用 `buildRunView(svc, false)` 把正在跑的服务判成 degraded 再去 start, 拿到 409 记成失败,
boots.jsonl 里 6 个成员全 failed 并按 critical 发了通知。自启配置实际什么也没决定。
另外 `critical` 写死在名单里, 看护开关可以关掉, 开机恢复还给 autoRestarts 灌水。

托管进程和容器同在一个 cgroup, 每次重建 webx 都会把正在开发的服务一起杀掉。

## Decision

1. 注册项只有一个持久开关 `pinned` (常驻)。语义: 面板开机时拉起; 崩溃后无限退避重试 (30s, 1m, 2m, 5m 封顶),
   永不自动停用; 用户手动停止仍然照停。`critical`, 自启组, 自启计划, 看护开关, `bootRecoveredAt` 全部删除。
2. 拉起只有一个负责方: watchdog.ts。`bootPinned()` 在 listen 后 `HX_WEBX_BOOT_DELAY_MS` (默认 5s)
   并行启动所有未在跑的常驻服务; 已在运行或端口已有应答的跳过。结果写 `boot.started` / `boot.finished` 事件,
   有失败时发一条 `boot.failed` 通知。失败的常驻服务随后由看护循环按退避继续重试。
   `HX_WEBX_AUTOSTART=false` 关掉开机拉起 (环境变量名沿用, compose 不用改)。
3. 启动对账把"进程已不在"的记录改判 `stopped` 而不是 `failed`: 开机时发现的死进程是历史, 不是崩溃,
   看护不回拉它。非常驻服务因此在主机重启后保持停止, 这是有意的行为变化。
4. 服务进程通过 `systemd-run --user --scope --unit hxwebx-<name>-<ts>` 脱离容器 cgroup (launcher.ts `escapeArgs`)。
   nsenter 不再带 `-p`: 容器已共享宿主 pid 命名空间, 进入 pid 命名空间会让 nsenter fork 并把父进程留在容器 cgroup。
   这样整条 nsenter, setpriv, env, sh, systemd-run, bash 都是 exec, 记录的 pid 就是服务本体;
   容器重建后对账看到 pid 仍活着就直接接管。没有用户 bus 时原地运行 (旧行为); `HX_WEBX_ESCAPE_CGROUP=0` 关掉。
   preStart, git pull, 宿主探测这类短命令不脱离。
5. 迁移 (migrate.ts, 服务端启动时在任何存储加载前跑, 记在 `data/migrations.json`, 幂等):
   pinned = 自启组成员 ∪ 计划里的服务和组成员 ∪ `critical: true` ∪ 旧名单 (hx-pxy, hxcp, hx-browser, 显式 false 除外);
   删除 `critical` 字段; registry.json 与 groups.json 先备份成 `*.pinned-v1.bak`;
   autostart-plan.json 与 autostart.json 改名为 `*.migrated`。端口一个都不动。
6. 组启动用真实健康检查判断成员是否已在运行, 不再把在跑的服务判成 degraded 后撞 409。

## Consequences

- 本机迁移结果: hark2api, hark-console, hxoa, hx-pxy, hxcp, hx-email, hx-browser 为常驻。
- node-maint-api/web 不是常驻, 主机重启后不再自动起来 (以前能起来只是因为关机时正在跑)。在面板打开常驻即可。
- 这次部署本身还会杀一次旧 cgroup 里的进程 (它们是旧代码拉起的); 之后由新代码拉起的进程活过容器重建。
- 看护对常驻且守护化的服务做端口探活, 其余服务仍只看 pid。

## Alternatives considered

- 什么都不改, 只修 `buildRunView(false)`: 三套机制仍然并存, 用户仍要理解组自启, 计划和看护开关三个概念,
  而开机时实际决定一切的是看护。删掉两套比修好它们更简单。
- 保留自启计划 (顺序, 延迟, 等待就绪) 只删组标记: 计划从迁移后从没被编辑过, 顺序依赖在本机全部是同仓库 api+web,
  并行启动加崩溃重试已经覆盖; 再留一个编辑器就是多一个概念。
- 通过写宿主 `cgroup.procs` 脱离 cgroup: 需要 root 和对 cgroup 树的写权限, 且没有单元名可查;
  `systemd-run --user --scope` 在用户会话里可用 (实测从容器内经 nsenter 落到
  `user@1000.service/app.slice/hxwebx-*.scope`), 并且失败时能退回原地运行。
- 系统级 scope (`systemd-run --scope --uid`): 也可行, 但进程会挂在 system.slice 下, 与用户其它开发进程分开,
  且要 root 身份调用; 用户级 scope 与 linger 配合已足够。

Supersedes the autostart half of .agents/notes/archived/feature/2026-09-15-service-groups-and-autostart.md (its groups half is superseded by .agents/notes/implemented/feature/2026-12-10-webx-run.md)
and .agents/notes/archived/feature/2026-10-05-critical-services-never-give-up.md.
