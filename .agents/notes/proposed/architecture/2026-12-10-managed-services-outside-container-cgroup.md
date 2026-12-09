# Agent Note: 托管服务移出面板容器的 cgroup

Status: proposed

## Problem

面板托管的服务经 nsenter 进入宿主的 mount, pid, ipc, uts, net 命名空间, 但**不进 cgroup 命名空间**,
所以它们留在 hx-webx 容器的 cgroup 里 (实测 `cgroup.procs` 有 48 个进程, `docker stats` 显示 9.49GiB 与 575 个 PID, 面板自己只有约 121MB)。
后果有三:

- `docker restart` 或 `docker compose up -d --build` 会杀掉整组服务, 升级面板就是整机服务的一次停机;
- 容器的内存与 CPU 上限没法设, 设了就是限整个服务群;
- docker stats 看不到面板自己的真实占用。

2026-09-14-panel-launch-services.md 把这记为已知缺口。这是单向门 (进程归属, 停止语义, 对账, 资源统计都变), 由用户决定。

## Proposal

托管服务改用宿主用户的 systemd 启动: `systemd-run --user --scope --unit=hxwebx-<name> --collect` (经 nsenter 进入宿主后以宿主用户执行)。
停止改为 `systemctl --user stop hxwebx-<name>.scope` (先 SIGTERM, `stopTimeoutMs` 后 SIGKILL), 对账从 PID 改为查 unit 状态, 资源读 unit 的 cgroup。
宿主需要 `loginctl enable-linger <user>`, 否则用户 manager 在登出后退出。已在跑的服务不迁移, 下一次由面板启动时才进 unit。

## Acceptance criteria

- 重建面板容器后, 由面板启动的服务进程与端口都还在, 看护不把它们记成崩溃;
- 停止, 杀死, 日志, 看护重启的现有行为与测试不变;
- `docker stats hx-webx` 只反映面板自己;
- 没有 linger 或没有 systemd 的宿主退回现在的进程组方式, 并在 `/api/autostart/host` 里说明。

## Risks

- 依赖宿主用户 systemd 与 linger, 无图形登录的机器上用户 manager 可能不在;
- 进程组语义变成 unit 语义, `daemonized` (fork 后自己退出) 的判据要重写;
- 回退困难: 已在 unit 里的服务, 回到旧版本面板后不再被识别为托管。

## Alternatives considered

- **什么都不做**: 零风险, 但每次升级面板都是全量停机, 正是部署平台最该避免的事。
- **nsenter 加 `-C` 并把 PID 写进宿主的某个 cgroup**: 不依赖 systemd, 但要自己管 cgroup 树的创建与清理, 等于重写一个简陋的 systemd。
- **面板改为宿主直跑 (systemd 单元), 不再用容器**: 一次解决归属问题, 但放弃了镜像化部署与依赖隔离, 且需要宿主装 node。
- **docker run 每个服务一个容器**: 隔离最好, 但服务依赖宿主工具链 (uv, node 版本, 项目路径), 容器化每个服务远超这个面板的范围。
