# Agent Note: webx 换版不丢它管的程序, 新版认不全就自动回到上一版

Status: implemented

## Problem

`scripts/redeploy.sh` 只用 `/healthz` 决定新镜像留不留。新 webx 能答 `/healthz` 却可能认不出正在跑的东西: 进不去 systemd --user
(nsenter 坏了), `apps.json` 读不懂, runtime.json 对不上。这时程序本身还在跑, 但面板上全是 "未运行", 停不了, 看护也没了,
而且旧镜像已经被 latest 顶掉。另外, launcher 之前的服务 (`data/registry.json`) 还跑在 `hxwebx-<name>-<ts>.scope` 里,
名字带时间戳, 每次启动都变, 闸门没法按名字核对, 启动器也看不到它们。

## Decision

1. **闸门按 unit 名核对接管** (scripts/redeploy.sh, scripts/adoption.py):
   - 切换前向旧 webx 要 `GET /api/apps/claims`, 得到它管的 unit 全集; 旧版没有这个接口时从 `GET /api/apps` (各 APP 的 `units`)
     和 `GET /api/services` (`run.unit`, 或从 `run.cgroup.path` 取 scope 名) 拼出来。孤儿不算它管的。
   - 新容器过 `/healthz` 后, 在 `HX_WEBX_ADOPT_TIMEOUT` (默认 60s) 内, 新 webx 的 claims 必须 `ready` (启动器的开机接管跑完),
     systemd 可达, 并包含切换前那些 unit 中**此刻仍在宿主上跑的每一个**。做不到就回滚到 `hx-webx:previous`。
   - 切换中自己退出的 unit 不算 (只要求 `systemctl --user list-units` 里还活着的), 免得一个正常退出的程序把好版本打回去。
   - 没有 token, 没有 python3, 或旧 webx 不健康时闸门关闭, 只看 `/healthz`, 日志写明。
2. **`/api/apps/claims`** (AppControl.claims): `{ systemd, ready, apps: [{id, units}], services: [{name, unit, pid}], orphans, units, checkedAt }`。
   services 来自 ServiceControl.claims: 活着的托管记录的 `unit`, 没有就读 pid 的 cgroup 取 scope 名。
3. **旧 scope 服务懒迁移** (ServiceControl.startUnit): systemd --user 可达时, 面板服务的每次新启动都进
   `hx-app-svc-<slug>.service` (名字不是干净 slug 时加 6 位 hash), 记 `ManagedRun.unit`。已在 scope 里跑的照旧按 pid 接管, 不碰,
   等用户 (或看护) 下次启动它时才换进 unit。`HX_WEBX_SERVICE_UNITS=0` 退回 scope。
   - `Restart=no`: 崩溃看护仍归 webx 的 watchdog (退避, 熔断, 事件都在那里), 不让 systemd 和 watchdog 两头重启。
   - `RemainAfterExit=yes`: 命令 fork 到后台后自己退出时, 后台进程留在 unit 的 cgroup 里, 和 scope 时一样; 下次启动前先 stop 这个 unit。
   - 停止用 `systemctl --user stop` (连 fork 出去的子进程一起); 日志读 journald (`logFile: journal:<unit>`), preStart 输出仍在 `data/logs/<name>.log`。
   - 启动器把这些 unit 算作服务认领的, 不列为孤儿。
4. **降级兼容**: `ManagedRun.unit` 是新增可选字段, 旧 webx 原样保留它, 按 pid 和 pgid (systemd 让主进程当会话首进程) 照样能停;
   `apps.json` 里本版不认识的键 (顶层和每个条目) 原样写回, 更高版本只读不写。

## Consequences

- 换版的失败面从 "新版能答 HTTP" 收紧到 "新版接得住切换前的每一个程序"; 代价是闸门最多多等 60s。
- 回滚后再跑 `wait_adopted` 只记日志: 上一版也认不全时程序照跑在 systemd 里, 不再来回切。
- 卡片上 unit 服务的最近日志不显示 (不在每次轮询里跑 journalctl), 日志弹窗照常从 journald 读。
- 已知未做: 面板服务进 unit 后, webx 不在时仍没人重启崩掉的服务 (Restart=no); 要交给 systemd 得先让 watchdog 按 MainPID 跟踪, 另开 issue。

## Alternatives considered

- **什么都不做, 只看 /healthz**: 最简单, 已有回滚。但 2026-12-28 那类事故里新版答得了 HTTP, 认不出东西, 闸门照样放行, 正是要堵的洞。
- **闸门只比宿主上 `hx-app-*` 和 `hxwebx-*` 的列表**: 不用问旧 webx。但已装 unit (runner: unit) 名字不固定, 列不出来; 旧 webx 早已丢掉记录的
  scope 也会被要求接管, 永远过不了闸。以旧 webx 自己认领的为准才公平。
- **把面板服务直接导入成启动器 APP (apps.json)**: 一处管所有进程。但 preStart, 端口闸门, 守护化处理, watchdog 熔断都在 ServiceControl,
  搬过去要么丢语义要么重写一遍; 两个界面还会同时出现同一个服务。这次只换进程归属, 声明和语义不动。
- **迁移时重启正在跑的 scope 服务**: 一次迁完, 代码更少。但违背 "不打断正在跑的", 主人的服务会在升级时断一下。
- **Restart=on-failure 交给 systemd**: webx 不在时也能拉起。但 watchdog 按 pid 判死活, systemd 换了 pid 后两边会抢着起同一个端口; 先不做。
