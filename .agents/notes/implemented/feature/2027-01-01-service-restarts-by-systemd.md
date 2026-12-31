# Agent Note: 面板服务的崩溃重启先交给 systemd, 看护跟随 MainPID

Status: implemented

## Problem

面板服务 (`data/registry.json`) 跑在 `hx-app-svc-<name>.service` 里, 但 unit 是 `Restart=no`, 崩溃后只有 webx 里的 watchdog
(5s 一轮, 按 pid 判死活) 会重启它。webx 不在 (换版, 崩溃, 重建) 的这段时间里崩掉的服务没人拉; webx 回来时
`runtime.reconcile()` 看到 pid 已死就记成 stopped, 也不再管。直接把 unit 改成 `Restart=on-failure` 又不行: systemd 换了 pid,
watchdog 以为进程死了, 会再起一份去抢同一个端口。

## Decision

1. **unit 由 systemd 重启**: `startUnit` 建 unit 时 `Restart=on-failure`, `RestartSec=2`, `StartLimitIntervalSec=60`, `StartLimitBurst=5`。
   退出码 0 (包括 fork 到后台后自己退出的命令, `RemainAfterExit=yes`) 和 SIGTERM 不算失败, systemd 不重启
2. **看护跟随 systemd** (`server/src/serviceUnits.ts` 的 `syncUnitRuns`, `ServiceControl.syncUnits`): 每轮巡检先对所有带 `unit` 的
   running 记录跑一次 `systemctl --user show`:
   - `activating` / `deactivating` (重启间隔中, 或正在停): 本轮不碰这个服务
   - `active` 且 MainPID 变了: 记录改到新 pid, `startedAt` 取 unit 的 `ActiveEnterTimestamp`, 记 `service.systemd_restarted` 并通知
   - `failed` (达到启动上限, systemd 放弃): 记录改 failed, 记 `service.systemd_gave_up`; 这才算一次崩溃, 交给 supervisor 的熔断/退避,
     看护重启时先 `reset-failed` 再建 unit
   - 其他 (unit 没了, 或主进程正常退出后 active/exited): 照旧按 pid 判断
3. **开机对账**: `runtime.reconcile()` 不再按 pid 判 unit 记录; webx 启动后先跑一次同步 (boot 模式), 再跑启动器接管, 所以
   `/api/apps/claims` 的 `ready` 在 webx 不在期间发生的重启都被看到之后才为 true。boot 模式下 unit 没了或 failed 且 pid 已死的记录记 stopped,
   与 reconcile 对无 unit 记录的规则一致 (开机发现的死进程不是要回应的崩溃; 常驻服务由开机拉起负责)
4. **claims 按名字认领 unit 记录**: running 的 unit 记录即使此刻 pid 不在 (systemd 正在重启) 也算认领, 换版闸门只要求宿主上还活着的 unit
5. **面板的停和杀不被 systemd 撤销**: 停止走 `systemctl stop` (取消排队中的重启); "杀死" 按端口发信号后再 stop 这个 unit
   (SIGKILL 对 systemd 是失败); 启动时进程立刻死掉的, 判失败前先 stop unit, 免得 systemd 继续跑完 5 次

## Consequences

- webx 不在时崩溃的面板服务 2s 后被拉起, 新 webx 接管新 pid, 不重启它; `server/test/service-restart-systemd.test.mjs` 在 CI 的真 systemd --user
  上验证 (webx 在/不在两种崩溃, 闸门, systemd 放弃后看护接手, 停和杀是最终的)
- 一场崩溃循环先在 systemd 里转最多 5 次, 再进 supervisor 的计数; 非常驻服务到被自动停用之前重启的次数比以前多
- 看护每轮多一次 `systemctl show` (只在有 unit 记录时, 一次查全部)
- 还在旧 `hxwebx-*.scope` 里的服务没有这层, 下次启动进 unit 后才有

## Alternatives considered

- **什么都不做, 看护全归 watchdog** (`Restart=no`): 退避和熔断只有一处, 最简单。但 webx 不在时服务就是没人管, 换版窗口和 webx 自己崩溃时正好最需要
- **`Restart=always`**: 连正常退出也重启。但守护化命令本来就是退出码 0 后留子进程在 cgroup, `always` 会反复重跑启动命令, 和第一次起的后台进程抢端口
- **看护完全交给 systemd, 删掉 supervisor**: 少一套逻辑。但常驻服务 "永不放弃, 按 30s/1m/2m/5m 退避" 和非常驻 "两次熔断后停用并通知" 都是 systemd 的
  start limit 表达不了的; 通知和事件流也在 webx 里
- **webx 不在时由 guard.sh 代为看护**: 不改 unit。但 guard 是 5 分钟一次的定时器, 要重新实现 pid/端口判定, 还会和回来的 webx 抢着起服务
