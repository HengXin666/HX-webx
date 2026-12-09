# Agent Note: 服务端平台化 —— 聚合快照, 通知渠道, 自启计划, 部署字段, 低占用

Status: implemented

## Problem

用户原话 (issue #1, 本条是其中的服务端部分 #2):

> 「用 HX-UI 对其前端交互进行重构。1. 功能与优化: 保留其所有功能并进行全面优化(包括通知, 部署等), 让它更好用一点。2. 结构评估: 看看目前还缺什么东西, 缺什么结构。3. 定位类似于一个单机整体的临时服, 或者本地服务部署监控平台: (a) 覆盖部署和监控功能; (b) 支持开机自启动及相关交互; (c) 资源占用要尽可能低。」

动手前实测 (一个面板标签页, 32 核机器):

```text
  面板每 3s 拉 5 个接口, 约 100 请求/分钟, 每条都进 morgan 日志
  resources.json (1.3MB) 每 30s 整份重写, 约 3.7GB/天写盘
  服务日志只在启动时轮转, 长跑服务超过 5MB 上限 (gh-pool-api.log 8.5MB)
  data/ops/events-*.jsonl 永不清理
  通知只有桌面一条通道; 离开桌面会话时服务崩了没人知道; 被限流的通知静默丢弃
  自启只能按组, 单个服务要建一人组; 只记最后一次结果, 没有开机历史, 看不出宿主层会不会把面板拉回来
  部署只有 startCommand: 没有构建步骤, 没有 env, 停止宽限与就绪超时写死
```

## Decision

数据形状先行, 全部是新增接口与可选字段, 旧接口响应不变 (AI 客户端在用)。共享形状在 `server/src/platformTypes.ts`, 由 `types.ts` 再导出。

### 一、低占用

- `resources.json` 改为每 5 分钟写一次, SIGTERM / SIGINT 时再写一次 (`ResourceMonitor.flush`)。
- 运行中的服务日志在已有的 15s 清扫里检查大小, 超过 5MB 用 copy-truncate 轮转 (服务持有 O_APPEND 的 fd, rename 会让它继续写进旧文件), 保留 3 代。
- 同一清扫每天一次删超过 `HX_WEBX_RETENTION_DAYS` (默认 30) 天的事件文件与轮转日志; 当前日志从不删。
- morgan 跳过成功的 GET/HEAD (除 /proxy): 轮询不再进日志, 写操作与错误照记。
- 事件日志大小改用 stat, 不再整份读文件。
- 没有新增定时器, 没有新增每个 tick 的子进程。

### 二、面板自身 HEALTHCHECK

`GET /healthz` 不需要登录, 只回 `{ok: true}`; Dockerfile 用 busybox wget 每 60s 探一次。
Docker 的 restart policy 不会因 unhealthy 重启容器, 它只让 `docker ps` 与外部看护看得见"进程在但不响应"。

## Consequences

- 崩溃 (非正常退出) 时资源曲线最多丢 5 分钟, 正常停止不丢。
- 超过保留期的事件与轮转日志会被删除, 这是有意的用户数据删除, 阈值可用环境变量放宽。

## Alternatives considered

- **什么都不做**: 零改动, 但实测的写盘量, 长跑服务无限增长的日志, 离开桌面就收不到的通知, 看不见的开机结果都留着。各项都是增量与可选字段, 旧接口不变, 回退只需撤掉新文件。
- **日志轮转用 rename 并通知服务重开**: 服务不认识这个信号; copy-truncate 是唯一不依赖服务配合的做法。
- **resources.json 改为追加写 + 压缩**: 写盘更少, 但文件格式要变, 读路径要重写; 5 分钟整份写已把写盘量降到 1/10。
- **HEALTHCHECK 用 node fetch**: 不依赖 busybox, 但每分钟起一个 node 进程 (约 40MB, 几十毫秒 CPU); busybox wget 几乎没有成本。
