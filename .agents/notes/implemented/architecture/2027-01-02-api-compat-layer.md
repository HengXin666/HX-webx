# Agent Note: hx-webxd 接上旧 `/api` 契约, `/proxy` 代填凭据, 面板认证和事件流, Agent 与脚本不用改

Status: implemented

## Problem

#47 要 hx-webxd 取代 Node 服务端, 而本机的 Agent 和脚本 (`run.sh webx`, `webx_onboard.py`, `scripts/redeploy.sh`, 各仓库按 docs/AI-INTEGRATION.md 写的 curl)
都对着 Node 的 `/api` 说话, 认的是 `{ ok, data, error }` 外壳, 字段名和状态码。PR 1 有库和领域模型, PR 2 有 unit 驱动和看护者,
但 HTTP 只有一个临时的回环控制面 (`internal/daemon/control.go`), 路径不是契约, 没有认证, 没有脱敏, 没有代理。

## Decision

1. **`internal/api` 按 Node 的路由表重写 `/api`**, 外壳, 字段名, 状态码照旧; 每条路由的去留见下表。契约测试 (`internal/api/contract_test.go`)
   按 AI-INTEGRATION.md 第 4 节 curl 速查的顺序走一遍。临时控制面和 `store.Events` 删除, 守护进程只有这一套 HTTP
2. **监听**: `--listen` 回环 TCP 加 `--socket` Unix socket (默认 `$XDG_RUNTIME_DIR/hx-webx/hx-webxd.sock`, 目录 0700, socket 0600), 至少一个。
   API 在开库和接管之后才挂上, 之前 `/api` 答 503, `/health/live` 照常答
3. **认证默认开** (`HX_WEBX_AUTH=off` 关), 受控前缀仍是 `/api` 与 `/proxy` 整个前缀, 只有 `/api/auth/*` 公开。四种凭据:
   - 会话 Cookie `hxwebx_session`: 与 Node 同一格式 (base64url JSON `{u,exp}` + HMAC-SHA256), 导入的签名密钥不变, 切换前签的会话照样有效; 口令是同参数的 scrypt
   - agent token (`Authorization: Bearer hxw_...`): 从库里读, 写一份到 `$XDG_CONFIG_HOME/hx-webx/agent-token` (0600)。
     导入的 token 与 Node 写到 `~/.hxwebx/agent-token` 的那份相同, 所以读旧文件的脚本不用改; 守护进程既不创建也不删除家目录下的旧文件
   - 桌面 token (`hxd_...`): 每次启动随机生成, 写到 `$XDG_RUNTIME_DIR/hx-webx/token` (0600), 给桌面客户端用, 不落库
   - 本机对端免认证, 与 Node 的回环豁免同义但收窄: 回环 TCP 按 `/proc/net/tcp{,6}` 查客户端 socket 的属主 uid, Unix socket 用 `SO_PEERCRED`,
     只有同 uid 或 root 算本机 (root 本来就能读 token 文件)。同机别的用户从回环连进来要凭据, Node 版不分
   - 首次启动 (库里没有登录) 生成口令, 只写进 `$XDG_CONFIG_HOME/hx-webx/INITIAL-PASSWORD.txt` (0600), 日志只说文件在哪
4. **脱敏在出口统一做** (`writeAPI` 对每个 `/api` JSON 回包走 `RedactPayload`): `startCommand` `preStart` `command` 按命令行规则,
   `args` `exec` 按 argv, `env` 按变量名和值形状, `message` `content` `logTail` `recentLog` 按自由文本; 规则逐条移植 `server/src/redact.ts` (#44)。
   写入时原样读回的 `[REDACTED]` 恢复成库里的值, 改过的占位符 400 (`restore.go`)。事件入库前消息先脱敏, 日志和错误也过同一个函数
5. **`/proxy/<name>/...`** 用 `httputil.ReverseProxy` (含 WebSocket 升级), 只剥掉 `<name>` 前缀; 目标是健康检查最后答过的那个栈 (127.0.0.1 或 ::1)。
   Cookie 和 Authorization 只有一个写入点 (`forwardHeaders`): 剥掉自己的会话 Cookie 和自己签发的 token, 保留别的;
   bearer/basic/header 凭据直接加头, form-login 由 broker 代登录并缓存票 1 小时, 并发首个请求合并成一次登录, 下游 401/403 作废票;
   `sessionOnly` 头只给口令登录会话 (会话有效且不带 Authorization / x-api-key), 其余请求剥掉客户端自带的同名头。不可达答 502 JSON
6. **健康检查按需做**: 读接口顺手探, 3s 内不重探, 用户停止的服务 60s 一次且不计失败; 没有后台定时探测, 空闲时不发请求
7. **事件总线** (`api.Bus`): 看护者, 部署, 登录, 通知结果都经它入库; 入库后推给 `GET /api/stream` (SSE, `event: ops` 每条事件,
   `event: snapshot` 带新 ETag, 有订阅者时每 2s 重算一次, 25s 心跳), warn/error 且不是 `notify.*` / `deploy.step` 的事件转成告警交给路由
8. **通知路由** (`internal/alert`): 渠道 (桌面 `notify-send`, webhook), 规则 (kind 通配 + 最低级别), 免打扰 (按配置的 IANA 时区, 可跨午夜,
   `allowErrors`), 每渠道同 tag 60s 去重, 每分钟 6 条上限, 被限流丢掉的条数附在该渠道下一条送达的通知里; 每个结果记 `notify.sent|skipped|failed`。
   配置存在库的 `notify_config`, 读接口 webhook 只给 `urlMasked`, header 值 `***`, 写入时省略 url 或写 `***` 沿用已存的值
9. **重新部署映射到 unit**: `git pull --ff-only` (可选) 和 `preStart` 各是一个 `systemd-run --wait --pipe` 的一次性 unit `hx-deploy-<name>.service`,
   在 `hx-webx-svc.slice` 里跑, 带服务的 env, 超时 2 / 10 分钟; 两步都过了才 `Relaunch` 服务的 unit, 新 unit 这一次跳过 ExecStartPre (spec hash 不变)。
   构建失败时服务的 unit 一个调用都不收, 旧实例继续服务。每步一条 `deploy.step`, 结束 `deploy.finished`, 失败另记 error 级 `deploy.failed` 供路由
10. **端口查询** 读注册表加 `/proc/net/tcp{,6}` 里 LISTEN 的 socket, inode 对到 `/proc/*/fd`, 不起 ss / lsof; 只看得到本用户能读的进程
11. TTL 到期的服务每 15s 清一次, 从组成员里摘掉, 不动进程

### 路由表

| 路由 | 去留 | 说明 |
| --- | --- | --- |
| `GET /api/services`, `GET /api/services/:name` | 照旧 | 视图字段照旧; `run` 从 unit 读 (`mode: systemd-unit`, `logFile: journald:<unit>`, 多了 `unit` `memoryBytes` `cpuNanos` `tasks` `stale`), `respawn` 由熔断器换算 |
| `POST /api/services`, `PUT /api/services/:name` | 照旧 | 同一个构建函数, 最后过 `service.Parse`; source/pinned/egressGroup/部署字段缺省沿用, 部署字段 null 清除; 名字转小写 |
| `DELETE /api/services/:name` | 照旧 | 只注销, 从所有组摘掉; `orphanRunning` 看 unit 是否还有主进程 |
| `POST /api/services/:name/start` | 改实现 | unit 启动, 400 / 403 / 404 / 409 (在跑, 端口被占) / 502 / 503 同 Node; `readyMs` `warning` `logTail` (journald) |
| `POST /api/services/:name/stop` | 改实现 | 只停守护进程管的 unit, 没管过的 409; SIGKILL 走 `systemctl kill` |
| `POST /api/services/:name/kill` | 改实现 | 停 unit 并向端口上的监听进程发信号, 注册保留, 没有进程 404 |
| `GET /api/services/:name/logs` | 改实现 | 读 journald (`tail` 行), 内容脱敏 |
| `POST /api/services/:name/pin` | 照旧 | |
| `POST /api/services/:name/redeploy` | 改实现 | 见上第 9 条, 200 / 502 都带 `data.steps` |
| `GET /api/ports/:port` | 改实现 | `/proc/net/tcp{,6}`, `processes[].args` 脱敏 |
| `GET /api/info` | 改实现 | `execMode: systemd-unit` 或 `unavailable`, `cgroupTrapped` 恒为 `[]`, 多了 `listen`; 不再有 `hostPid` `hostHome` |
| `GET/POST /api/groups`, `GET/DELETE /api/groups/:name`, `POST .../start|stop` | 照旧 | 成员按序启动等就绪, 反序停止, `items[].action` started/stopped/skipped/failed; 请求里的 `autostart` 被忽略 (pinned 取代了它) |
| `GET /api/snapshot` | 照旧 | 强 ETag, `If-None-Match` 304; 另有 SSE 推 ETag 变化 |
| `GET /api/stream` | 新增 | SSE |
| `GET/PUT /api/notify/config`, `POST /api/notify/channels/:id/test`, `GET /api/notify/center`, `POST /api/notify/center/read` | 照旧 | 通知中心从事件表查 |
| `GET /api/ops/events` | 改实现 | 从事件表查, `level` `service` `since` `day` `limit`; `buffered` 是总条数 |
| `GET /api/ops/watchdog`, `POST /api/ops/watchdog/tick`, `POST /api/ops/notify/test` | 改实现 | items 是两个看护者的 unit 状态; tick 让两个看护者各读一次 |
| `GET/PUT/DELETE /api/credentials[/:service]`, `GET /api/credentials/coverage` | 照旧 | 校验变严: 缺必填字段 400 (Node 只查 type) |
| `GET /api/auth/status`, `POST /api/auth/login|logout` | 照旧 | 429 节流, 登录成败进事件 |
| `/proxy/:name/*`, `/proxy/:name` | 照旧 | 见上第 5 条 |
| `GET /api/apps`, `GET/POST/PUT/DELETE /api/apps[/:id]`, `POST .../start|stop|restart`, `GET .../logs` | 改形状 | `{ apps: [声明 + status + managed], units, unitsReason, manager }`, 只有面板用; 面板的转换见 .agents/notes/implemented/architecture/2027-01-02-console-served-by-daemon.md |
| `GET /api/apps/scan`, `POST /api/apps/register`, `POST /api/apps/:id/check|update|rollback`, `POST /api/apps/trash` | 新增 | 应用管理 (`appmgr.Manager`) 由守护进程执行, 它拿着库的写锁 |
| `GET /api/services/:name/icon`, `GET /favicon.ico` | 简化 | 声明的 icon (绝对地址 302) 或服务的 `/favicon.ico`; manifest / `<link>` 发现不移植; 面板 favicon 204 |
| `GET /healthz` | 照旧 | 免登录 |
| `/api/reminders/*` | 去掉 | 410, 提醒已移到 HX-Island |
| `/api/apps/claims`, `/api/apps/discover`, `/api/apps/import`, `/api/apps-icon`, `/api/apps/:id/icon` | 去掉 | 发现与导入由 `/api/apps/scan` + `/api/apps/register` 取代; 面板画类型图标 |
| `/api/ops/resources*` | 去掉 | 每个 unit 的内存, CPU, 任务数已在 `run` 里; 历史曲线不移植 |
| `/api/autostart*` | 不存在 | Node 里早已随 pinned 删掉, 文档过时 |

## Consequences

- 对同一个本用户进程, 认证语义与 Node 一致 (本机免登录); 同机别的用户, 以及 Flatpak 一类看不到 `/proc/net/tcp` 属主的客户端要带 token
- 首次登录或改口令时 scrypt 要 16MB 临时内存, 算完立刻还给系统; 实测 45 个服务的库, 空闲 VmRSS 10.8 MB (PR 2 同样测法 9.5 MB), 40 次读加一次登录后 14.3 MB, 峰值 33 MB
- 重新部署的构建输出只回到步骤消息的尾巴 (脱敏后), 不进服务的 journald
- 事件里的消息入库前就脱敏, 原文不落库
- 多了一个依赖 `golang.org/x/crypto`, 只用它的 scrypt, 为了认 Node 存的口令哈希
- 面板由 `serve --web-root` 托管 (PR 5); 切换 (PR 4) 前 hx-webxd 另开端口, 两边不会同时管一个 unit, 前提是切换时只留一边

## Alternatives considered

- **什么都不做, 继续让 Node 提供 `/api`, 守护进程只管 unit**: 现成, 前端不用动。但那样 Node 要通过某个接口去遥控守护进程, 两个进程各有一套服务状态,
  特权容器也去不掉, 正是 #47 要拆的东西
- **复用临时控制面, 让 Agent 改用新路径**: 代码最少。但 "现有 Agent 和脚本不改" 是硬要求, 各仓库里散着按 AI-INTEGRATION.md 写的 curl, 改不过来
- **在 Go 里内嵌 Node 的响应 (反向代理到 Node)**: 切换更平滑。但要一直跑两个服务端, 内存和故障面都翻倍
- **回环一律免认证 (照搬 Node)**: 最贴近旧行为。但守护进程不在容器里以后, 同机别的用户连 127.0.0.1 就能以主人身份起进程; 按 socket 属主收窄对主人的脚本没有区别
- **回环也要 token**: 最严。但 AI-INTEGRATION.md 里的 curl 都不带头, 本机 Agent 会全部 401, 而且多半不看返回值 (见 guard.ts 的注释)
- **用 D-Bus 库发桌面通知**: 不起子进程。但要多一个依赖和会话总线的重连处理; `notify-send` 一次一个短命令, 通知本来就少且限流
- **定时后台健康检查 (Node 每 3s)**: 面板打开时状态更新更快。但空闲时对 45 个端口持续发请求, 违背低占用; SSE 只在有人订阅时才触发探测
- **重新部署时直接 Restart, 让 ExecStartPre 自己构建**: 少一个一次性 unit。但那样先停后建, 构建失败时旧实例已经没了, 违背 "先构建, 失败保留旧实例"
