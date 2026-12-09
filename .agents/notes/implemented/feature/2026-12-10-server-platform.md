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

### 三、部署字段与重新部署 (deployFields.ts, hostExec.ts, deploy.ts, routes/deploy.ts)

- 注册项可选字段 `env`, `preStart`, `stopTimeoutMs`, `readyTimeoutMs`, 校验在 `parseDeployFields` (边界一处, POST 与 PUT 共用)。
  缺省 = 保留原值, `null` = 清除: 老客户端按整项替换提交, 不带这些字段, "缺省即清空"会让 env 在一次编辑里静默丢失 (与 `critical` 同一理由)。
- 默认值就是原来的写死值: 就绪 8s, 停止宽限 5s, 杀死后复核 400ms (复核改为轮询, 进程先退出就先返回)。
- `preStart` 在 spawn 之前, 在 workdir 下, 带同一份 env 执行, 输出进服务日志; 非零退出记一次 start_failed 并返回 502, 什么也不 spawn。
  面板与自启的启动跑它, 看护的崩溃重启不跑: 代码没变, 而看护一轮是串行的, 一个长构建会让所有服务的自愈一起等。
- `POST /api/services/:name/redeploy {pull?}`: `git pull --ff-only` → preStart → 停止 → 启动 (跳过 preStart)。
  **构建在停止之前**: 构建失败时旧实例原样在跑。每步一条 `deploy.step`, 首尾 `deploy.started` / `deploy.finished`, 失败发 `deploy.failed`。

### 四、通知: 渠道 + 路由 + 免打扰 + 汇总 + 已读游标 (notifyConfig.ts, notifyHub.ts, routes/notify.ts)

- 渠道: 固定的 `desktop` (原 Notifier) 加任意个通用 webhook (url, method, headers, JSON body 模板), ntfy / Telegram / Gotify 都是一个模板。
- 路由规则: `kinds x minLevel -> channels`, kind 支持 `*` 与 `service.*` 前缀。默认配置 = 以前的行为 (一切发桌面)。
- 免打扰: 时段内不发 (可选放行 error), 但照样写 `notify.skipped` 事件; 按 IANA 时区算, 因为容器默认 UTC。
- 被每分钟上限丢掉的条数记在渠道上, 下一条送达的通知附一行汇总。Notifier 的返回值多了 `rateLimited`。
- 面板内通知中心: 未读 = 已读游标之后的 warn/error 事件 (去掉 notify.* 与逐步的 deploy.step); 游标存 `data/notify.json`, 只进不退。启动时从最近 7 天的事件文件装回最多 200 条, 之后订阅 EventStore。
- webhook 的 url 与 header 值 GET 时一律掩码; PUT 省略 url 或写 `***` 表示沿用。`notify.json` 以 0600 落盘。
- 记账只有一处: NotifyHub 为每个渠道的每个结果写一条事件, Watchdog.notify 只是 `hub.dispatch`。
- 资源告警仍然只进事件流 (见 2026-10-27-resource-monitor.md 的否决); 提醒 (reminders) 仍直调 Notifier, 它们是用户亲手配置的、需要按钮与声音的通知, 不走路由。

### 五、自启计划 + 开机报告 + 宿主层状态 (autostartPlan.ts, autostart.ts, hostAutostart.ts, routes/autostartPlan.ts)

- 计划 `data/autostart-plan.json` 是有序的 `{kind: group|service, name, delayMs, waitReady, readyTimeoutMs}`。
  `data/autostart.json` 已被"上次结果"占用, 所以计划另起一个文件。
- **组上的 `autostart` 标记仍是"这个组自不自启"的唯一事实**: `reconcilePlan` 每次读时删掉标记为 false 的组项, 把标记为 true 但不在计划里的组追加到末尾。
  这同时就是迁移, 对自己的输出再跑一遍不变。PUT 计划时反向写组标记, 两边不会分叉; 老客户端用 `POST /api/groups` 改标记照样生效。
- 单个服务项走 `GroupControl.startGroup` 的一人组, 跳过 / 接管 / 自启自己的判据只有一处。
- `waitReady` 只等本轮真正启动、但还没通过健康检查的成员; 超时记 `not_ready`, 后面的项照常继续 (失败不中断, 与组启动一致)。
- 每次非延后的编排写一行 `data/ops/boots.jsonl` (保留最新 100 份), 有失败项时按路由发 `autostart.failed`。
- `GET /api/autostart/host` 经宿主通道跑 `systemctl is-enabled docker` 与 `docker inspect` 读 restart policy, 60s 缓存, 只在有人问时跑。
  `scripts/install-autostart.sh` 幂等地补齐这两项, 用 `docker update --restart`, 不重启容器。

### 六、聚合快照 `GET /api/snapshot` (snapshot.ts, routes/snapshot.ts)

一次返回服务行, 组汇总, 待关注计数, 看护汇总, 未读通知数, 服务端信息, 上次自启。
强 ETag 是响应体的 sha1, `If-None-Match` 命中回 304。
服务行**不含** `uptimeSec`, `lastCheckedAt`, `recentLog`: 它们每次读都变, 留着 ETag 永远不命中;
`recentLog` 还要为每个服务读一次日志尾巴, 所以 `buildRunView` 多了 `withLog: false`。
组汇总从同一批服务行算, 不再走 `buildGroupView` 的第二遍。

## Consequences

- 面板前端可以只轮询 `/api/snapshot` 一个接口, 没变化时是 304 无体。
- 新的落盘文件: `data/notify.json`, `data/autostart-plan.json`, `data/ops/boots.jsonl`; 全是版本化的小文件, 读坏时回默认, 不影响启动。
- 崩溃 (非正常退出) 时资源曲线最多丢 5 分钟, 正常停止不丢。
- 超过保留期的事件与轮转日志会被删除, 这是有意的用户数据删除, 阈值可用环境变量放宽。
- `env` 会原样出现在 `GET /api/services`; 真正的秘密仍应走凭据 (credentials.ts) 或服务自己的配置文件。
- 重新部署是同步请求, 构建长的时候请求会挂到构建结束 (preStart 上限 10 分钟)。

## Alternatives considered

- **什么都不做**: 零改动, 但实测的写盘量, 长跑服务无限增长的日志, 离开桌面就收不到的通知, 看不见的开机结果都留着。各项都是增量与可选字段, 旧接口不变, 回退只需撤掉新文件。
- **不做快照, 让前端继续拉 5 个接口**: 零改动, 但每个标签页每分钟约 100 个请求, 每个都做健康检查与读日志尾巴, 且没有缓存协商。快照只是把已有的数据源拼在一起, 代价小。
- **SSE / WebSocket 推送**: 能把轮询降到接近零, 但事件流那篇已明确否决 (多一套断线重连与鉴权面); 快照 + 304 拿到大部分收益, 不重开那条决策。
- **ETag 用弱校验或时间戳**: Express 默认的弱 ETag 对已有接口一直存在, 但响应里有每次都变的字段, 从不命中。真正的修法是把易变字段移出快照, 而不是换一种 ETag。
- **通知做成每种服务一个内置渠道 (ntfy, Telegram, Gotify 各写一份)**: 体验更好填, 但三份代码三份维护; 通用 webhook + JSON 模板覆盖它们, 文档里给出模板。
- **浏览器 Notification 当主通道**: 已被否决 (标签页关了就没了), 面板内通知中心只做"补看"。
- **资源告警也走路由发桌面 / webhook**: 2026-10-27 已否决 (训练用户无视通知), 保持只进事件流, 现在它们出现在通知中心的未读里。
- **自启计划完全取代组的 autostart 标记**: 更干净, 但老客户端 (AI 与旧面板) 用 `POST /api/groups` 写这个标记, 两个事实源会分叉。保留标记为唯一事实, 计划只管顺序与延时, 迁移因此天然幂等。
- **单个服务的自启做成注册项字段 `autostart: true`**: 改动最小, 但无法表达与组之间的顺序和延时, 且注册项会开始知道编排的存在 (2026-09-15 的分层)。
- **把计划写进 `data/autostart.json`**: 那个文件已经存放上次结果, 混写会让两种生命周期的数据互相覆盖。
- **开机报告从事件流现算**: 不新增文件, 但一次编排横跨多条事件且与看护的事件交错, 重建"这一轮做了什么"要靠时间窗猜; 一份报告一行更直接。
- **preStart 失败时也照常启动**: 少一个失败面, 但旧产物配新代码是最难查的状态; 不启动并把日志尾巴返回更诚实。
- **重新部署先停再构建**: 实现更直, 但构建失败会让服务在没有新版本时也挂掉; 先构建只多占一次磁盘与 CPU。
- **重新部署失败自动回滚到上一个 commit**: 需要记录与恢复工作区状态, 对有未提交改动的工作区有破坏性, 这次不做; 失败时旧实例还在, 用户自己决定。
- **日志轮转用 rename 并通知服务重开**: 服务不认识这个信号; copy-truncate 是唯一不依赖服务配合的做法。
- **resources.json 改为追加写 + 压缩**: 写盘更少, 但文件格式要变, 读路径要重写; 5 分钟整份写已把写盘量降到 1/10。
- **HEALTHCHECK 用 node fetch**: 不依赖 busybox, 但每分钟起一个 node 进程 (约 40MB, 几十毫秒 CPU); busybox wget 几乎没有成本。
