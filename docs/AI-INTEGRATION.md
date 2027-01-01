# HX-Webx · AI 接入文档

> 本文档是给 **AI / 自动化脚本** 看的对接手册。读这一份就够了。
> 服务端地址：源码直跑默认 `http://localhost:3000`；
> 本机用 docker compose 部署时是 `http://localhost:36000`（先 `curl /api/info` 确认一下再动手）。

---

## 0. 一图流：接入流程

```
你（AI）要启动一个本地服务
        │
        ▼
① GET /api/ports/<port>   ──►  查询端口是否被占用（避免冲突）
        │
        ▼
② 启动你的服务（监听该端口）
        │
        ▼
③ POST /api/services      ──►  注册（name / port / host / healthPath / ttlMs...）
        │
        ▼
④ 告诉用户：去面板看 http://localhost:3000，或直接用 /proxy/<name>/
```

**核心铁律**：
1. 启动服务**前**，先查端口，端口冲突就不要硬上；
2. 服务起来后**必须**注册，否则用户/AI 都找不到它；
3. 临时服务的端口若不确定（如 `0.0.0.0:0` 随机端口），**先起服务再注册实际端口**；
4. 服务结束时调用 `DELETE` 注销（优雅），或让用户/你 `kill`（彻底杀进程）；
5. **需要反复启动的服务，注册时务必带上 `workdir` + `startCommand`** ——
   这样用户可以在面板上直接「启动 / 停止 / 看日志」，你也不必每次重新起一遍（见 §2.5）。
6. **一个项目的前端 + 后端要一起起停时，建一个服务组**（见 §2.10）——
   `POST /api/groups` 把两个注册名放进 `members`（**顺序就是启动顺序**），
   之后 `POST /api/groups/<组名>/start|stop` 一键整组，不要再逐个调 `/start`。
   想让它在面板重启后自动起来，注册组时带 `"autostart": true`。

---

## 1. 通用约定

- **Base URL**：`http://localhost:3000`（环境变量 `PORT` 可改）
- **内容类型**：请求 `Content-Type: application/json`；响应均为 JSON
- **响应包装**：所有接口返回 `{ ok: boolean, data?: T, error?: string }`
  - `ok: true` 时读 `data`
  - `ok: false` 时读 `error`（错误信息），HTTP 状态码同步为 4xx/5xx
- **注册名规范**：`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`，大小写不敏感（统一转小写），
  建议用 `kebab-case`（如 `my-blog`、`hx-llm-api`）

---

## 2. 接口速查

### 2.1 服务列表（发现）

```
GET /api/services
```

```json
{
  "ok": true,
  "data": [
    {
      "name": "my-blog",
      "host": "127.0.0.1",
      "port": 8080,
      "protocol": "http",
      "path": null,
      "healthPath": "/",
      "description": "我的博客",
      "source": "ai",
      "createdAt": 1725000000000,
      "updatedAt": 1725000000000,
      "ttlMs": 0,
      "groups": ["jungle"],
      "online": true,
      "lastCheckedAt": 1725000003000,
      "failCount": 0
    }
  ]
}
```

字段说明：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 注册名（唯一） |
| `host` | string | 目标主机，默认 `127.0.0.1` |
| `port` | number | 目标端口 |
| `protocol` | `http` / `https` | 协议 |
| `path` | string? | 根路径前缀（目标服务挂在子路径时） |
| `healthPath` | string | 健康检查路径，默认 `/` |
| `description` | string? | 描述 |
| `source` | `ai` / `manual` / `cli` | 注册来源 |
| `createdAt` / `updatedAt` | number | 时间戳（epoch ms） |
| `ttlMs` | number | 存活期限；`0` = 长期，>0 则到期自动下线 |
| `groups` | string[] | 该服务属于哪些服务组（**派生**字段，见 §2.10） |
| `online` | boolean | 当前是否在线（健康检查） |
| `failCount` | number | 连续健康检查失败次数 |

### 2.2 注册 / 更新服务

```
POST /api/services
```

请求体：

```json
{
  "name": "my-blog",
  "port": 8080,
  "host": "127.0.0.1",
  "protocol": "http",
  "path": null,
  "healthPath": "/healthz",
  "description": "AI 起的博客服务",
  "workdir": "/home/hx/code/my-blog",
  "startCommand": "npm run dev -- --port 8080",
  "source": "ai",
  "ttlMs": 0,
  "egressGroup": "美国落地"
}
```

- 仅 `name`、`port` 必填；其余可选。
- `egressGroup`：服务出网走的 **hx-pxy 出口组**名（它经中转页的代理服务接入，如 `http_proxy=http://127.0.0.1:20101`）。
  填了卡片和详情页显示「出口 <组名>」；这只是声明，面板不核对。缺省沿用已存的值，`null` 或空串清除。
- `workdir` 必须是**宿主绝对路径**（不是容器内路径）；填了 `workdir` + `startCommand`
  之后，面板卡片上才会出现可用的「启动」按钮（见 §2.6）。
- **同名重复注册 = 更新**（覆盖配置，`createdAt` 保留）
- 注册后服务端会立即做一次健康检查
- 成功返回完整服务视图（含 `online` 等运行态）

### 2.2b 编辑注册项（`PUT`，2026-10-11 新增）

```
PUT /api/services/:name
```

请求体与 `POST /api/services` **完全一样，只是不含 `name`**（name 在 URL 上，且不可改）：

```json
{
  "port": 8081,
  "description": "改过端口的博客",
  "startCommand": "npm run dev -- --port 8081"
}
```

- **语义是整项替换**：没给的字段回默认（`source`、`critical` 与 `egressGroup` 例外，缺省沿用原值 ——
  前者是"谁注册的"这个历史事实，`critical` 是基建保护，`egressGroup` 常由人在面板上补填，都不该因为一次编辑或 AI 重复注册而丢失）。
- 服务不存在 → `404`（**不会**像 POST 那样静默新建一项）。
- 校验/归一规则与 POST 共用同一段代码（端口范围、healthPath 派生、`~` 展开等），
  所以"注册能过、编辑被拒"这类不一致不会出现。
- **只改声明，不动进程**：改端口不会重启服务。若服务在跑，新端口要等下次启动才生效。

> 什么时候用 PUT、什么时候用 POST：改**已有**的一项 → PUT（名字错了会报 404，安全）；
> 新建或"有则覆盖"→ POST。AI 批量刷配置时若不确定服务在不在，用 POST 更省事。

### 2.3 查询端口占用（注册前必做）

```
GET /api/ports/:port
```

```json
{
  "ok": true,
  "data": {
    "port": 8080,
    "used": true,
    "services": [ /* 占用该端口的已注册服务 */ ],
    "processes": [
      { "pid": 12345, "command": "node", "args": [], "startedAt": null }
    ]
  }
}
```

- `used: false` → 端口空闲，放心用
- `services` → 已被哪个注册服务占用（含在线状态）
- `processes` → 系统层面占用该端口的进程（lsof/fuser 探测，未注册也可能查到）

### 2.4 注销（只移除注册，不杀进程）

```
DELETE /api/services/:name
```

> 适用于：服务自己正常退出、你要换端口重注册、只是不想再展示。
> **不终止进程。**

### 2.5 启动 / 停止 / 看日志（面板托管，★ 2026-09-14 新增）

注册项带了 `workdir` + `startCommand` 的服务，可以交给面板托管起停。

**启动**

```
POST /api/services/:name/start
Content-Type: application/json

{}          // 无需请求体
```

服务端会在 `workdir` 下执行 `startCommand`（`bash -lc`），随后在 8 秒内探测端口：

```json
{
  "ok": true,
  "data": {
    "name": "my-blog",
    "pid": 20990,
    "mode": "container-nsenter",
    "logFile": "/data/logs/my-blog.log",
    "startedAt": 1789393211499,
    "online": true,
    "readyMs": 406,
    "logTail": "…启动瞬间的日志…"
  }
}
```

- `online: false` + `warning`：进程起来了但端口没在宽限期内就绪（慢启动 / 端口与注册不一致）
- `ok:false`：失败原因直接写在 `error` 里，需要时附带日志尾巴

会被拒绝的情况：

| 状态码 | 原因 |
| --- | --- |
| 400 | 没配 `startCommand` 或 `workdir`；`workdir` 不存在 |
| 403 | 服务端 `KILL_ENABLED=false` |
| 409 | 服务已在运行；或端口被别的进程占用 |
| 502 | 命令自己退出了（错误信息里带日志尾巴，直接给用户看） |
| 503 | 当前环境没有可用的宿主执行通道（容器缺 nsenter 等） |

**停止**

```
POST /api/services/:name/stop
Content-Type: application/json

{ "signal": "SIGTERM" }   // 默认；"SIGKILL" 直接强杀
```

> **只停面板自己启动的进程组。** 手工在终端起的服务不在托管记录里，会返回 409
> 并明确拒绝 —— 要按端口清理请用 §2.7 的 `/kill`。停止**保留注册**，只是进程没了。

**看日志**

```
GET /api/services/:name/logs?tail=200
```

返回 `{ logFile, exists, size, truncated, content }`。日志是 stdout/stderr 合流落盘，
服务没被面板启动过就是空文件。文件不存在时 `exists:false`（不是错误）。

### 2.6 终止 / 杀死服务（最彻底）

```
POST /api/services/:name/kill
Content-Type: application/json

{ "signal": "SIGTERM" }   // 或 "SIGKILL"
```

| signal | 行为 | 适用 |
| --- | --- | --- |
| `SIGTERM` | 优雅终止：发信号让进程自行收尾；**保留注册** | 常规停止，可能还想再起 |
| `SIGKILL` | 强制杀死：直接干掉进程；**同样保留注册** | 进程卡死 / 不响应 SIGTERM |

> **2026-10-11 语义修正**：`SIGKILL` 此前会**顺手把注册项也删掉**，于是用户点「杀死」
> 看到的是"这个元素从列表里消失了"，而不是"进程被杀掉、元素显示为已停止"。
> 现在两个动作彻底分开：
>   · **杀进程** → `POST .../kill`（注册项保留，卡片显示「已停止」，可直接再「启动」）
>   · **移除注册** → `DELETE /api/services/:name`（`§2.4`，不杀进程）
> 两者都不再互相牵连。托管记录仍会被放开（`state=stopped / stopRequested=true`），
> 所以杀死之后**可以直接再启动**，不会被陈旧记录挡成 409。

响应示例：

```json
{
  "ok": true,
  "data": {
    "name": "my-blog",
    "signal": "SIGKILL",
    "results": [
      { "pid": 12345, "command": "node", "signal": "SIGKILL", "ok": true, "message": "已发送 SIGKILL 至进程 12345" }
    ]
  }
}
```

注意：
- kill 通过**端口反查进程**，因此会杀掉占用该端口的**所有**相关进程（同端口多进程场景要小心）
- 未找到进程 → 404；服务端 `KILL_ENABLED=false` → 403
- 杀死后如需重新使用该端口，先查 `2.3` 确认

### 2.7 服务图标（自动，不需要你做任何事）

面板卡片会显示你注册的服务的图标。服务端按下面的顺序自动找：

```
注册项 icon 字段 → PWA manifest 里最接近 192px 的图标 → <link rel="icon"> → /favicon.ico → og:image
```

- 你的服务本来就有 favicon 的话，**什么都不用做**。
- 想指定另一张图：注册时带 `"icon": "https://.../logo.png"`（或相对你服务的路径）。
- 服务离线时没有图标，卡片会显示注册名首字母 —— 这是正常的，服务起来后自动补上。
- 排障：`curl -sI <BASE>/api/services/<name>/icon`，`X-HX-Webx-Icon-Source` 会告诉你图标取自哪个地址。

### 2.8 关于 `host` 写法的提醒

`localhost` / `127.0.0.1` / `::1` 都表示本机回环，面板**三种写法都支持**，探测时会自动
把 IPv4 与 IPv6 两栈都试一遍（代理也会自动选通的那一栈）。所以不必纠结写哪个。

唯一要注意的是**别写错端口归属**：注册的 `port` 必须是浏览器能打开的那个 HTTP 端口
（前端 dev server 的端口），不是后端 API 端口。

### 2.10 服务组：一键整组启停 + 自启动（★ 2026-09-15 新增）

把一个项目的多个服务编成一组（典型：前端 dev server + 后端 API）。**组成员顺序 = 启动顺序**，
停止时按反序执行。

**建组 / 改组**（同名重复 POST = 更新，与 `/api/services` 同一套语义）

```
POST /api/groups
Content-Type: application/json

{
  "name": "jungle",
  "title": "Jungle 控制台",
  "description": "前端 + 后端",
  "members": ["jungle-api", "jungle-web"],
  "autostart": true
}
```

- `members` 里的每个名字**必须已经注册**，否则 400 并列出没注册的那些 —— 写错名字当场就知道。
- `autostart: true` 表示「服务端（容器）被系统拉起后，把这一组也一并带起来」。
- 组名规范与注册名相同（`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`，统一转小写）。
- **只改自启开关也要重发整组**（没有单独的 PATCH 接口）：先 `GET /api/groups` 拿到该组，
  改动 `autostart` 后整份 POST 回去。成员数组是有序的，服务端不提供"局部更新"是为了
  避免多出一条"哪些字段可局部改"的规则 —— 组永远只有一种写法。

**一键启动 / 关闭**

```
POST /api/groups/:name/start     // 按 members 顺序串行, 每个都等端口就绪(8s 宽限)再起下一个
POST /api/groups/:name/stop      // 按反序停止
```

```json
{
  "ok": true,
  "data": {
    "name": "jungle",
    "ok": true,
    "summary": "jungle: 启动 2 个",
    "items": [
      { "name": "jungle-api", "ok": true, "action": "started", "message": "已启动 (PID 20990, 412ms 就绪)", "online": true, "readyMs": 412 },
      { "name": "jungle-web", "ok": true, "action": "started", "message": "已启动 (PID 20997, 903ms 就绪)", "online": true, "readyMs": 903 }
    ]
  }
}
```

单条 `action` 的取值与含义（**`skipped` 不是失败**，别一律当成 error）：

| action | 含义 | `ok` |
| --- | --- | --- |
| `started` / `stopped` | 真的执行了 | true |
| `skipped` | 无需动作：已在运行 / 端口被别人占着 / 不是面板启动的（停止时） | true |
| `failed` | 真的失败了，`message` 是原因 | false |

- **失败与跳过都不中断后续成员**：一组里挂掉一个时，读 `items` 看其余几个的结果，
  不要因为第一条 `ok:false` 就认为整组没动过。
- **端口被占用的成员分两种**：健康检查**通过**说明服务其实已经在跑（常见于你自己在终端起的），
  记 `skipped`；健康检查**不通**才是真的起不来，记 `failed`。判据都写在 `message` 里。
- **组不记运行态**：`GET /api/groups` 里的 `runningCount` / `onlineCount` / `healthy`
  都是从成员的实时状态现算的，不会滞后。

**组成员被注销了怎么办**：组不会报错，那个成员在视图里标成 `missing`
（`membersView[].missing=true`），自启编排会跳过它。`DELETE /api/services/:name`
也会自动把它从所有组里摘掉（但不删组）。

**删除组**：`DELETE /api/groups/:name` —— 只删编排，**不会动任何进程**。

### 2.11 自启动：它到底保证什么（★ 2026-09-15 新增）

```
GET  /api/autostart        // 状态：实现方式 / 开关 / 会自启的组 / 上次编排逐条结果
POST /api/autostart/run    // 手动跑一轮（验证配置用，不改任何配置）
```

**先说清楚它不保证什么，免得把「面板能启动服务」当成「面板会开机自启」：**

| 层 | 谁负责 | 保证 |
| --- | --- | --- |
| ① HX-Webx 自己开机起来 | **Docker**（宿主的部署） | compose 的 `restart: unless-stopped` + Docker 服务开机自启；被停、没起来或卡死由宿主的 `hx-webx-guard.timer` 拉回（`scripts/install-guard.sh`） |
| ② 服务组跟着起来 | HX-Webx 服务端 | 服务端启动后按组拉起，结果落盘并在面板「自启」里可见 |

①不归本项目管，但**缺了它 ② 永远不会发生**。`GET /api/info` 的 `autostartMode` 如实说明当前环境：

| `autostartMode` | 含义 |
| --- | --- |
| `container-restart-policy` | 容器形态：restart policy 拉起服务端后，由服务端编排服务组 |
| `none` | 服务端在宿主直跑，没有可用的拉起机制（需要自己交给 systemd 之类） |

②的行为细节（都是刻意如此，别当成 bug）：

- **boot 触发有 12 秒宽限期**：Docker 往往比宿主自己的 systemd/桌面自启先就绪，
  抢跑会撞端口。宽限期内不发车，等不到就延后重试。
- **只拉「没人跑的」**：成员端口上已经有进程（比如你自己在终端起的）时记成 `skipped`，
  不去抢端口也不报错。
- **默认不把 HX-Webx 自己当成可自启的服务**（它是容器，由 restart policy 负责）。
- **编排不挡面板可用**：服务端先 `listen`，自启在后台推进，结果写进
  `<数据目录>/autostart.json`。

**什么时候调 `/api/autostart/run`**：用户问「自启到底配好了没」时，跑一轮比让他重启容器快得多；
返回体的 `items` 结构与 §2.10 的组启动完全一致。

### 2.12 运维：事件流 / 崩溃看护 / 桌面通知（★ 2026-10-04 新增）

```
GET  /api/ops/events?limit=200&level=error&service=<name>&day=YYYY-MM-DD
GET  /api/ops/watchdog                      // 看护总览 + 汇总 + 通知通道体检
POST /api/ops/watchdog/<name>  {enabled}    // 开关某个服务的崩溃看护
POST /api/ops/watchdog/tick                 // 立即巡检一轮（不等下一个周期）
POST /api/ops/notify/test                   // 发一条测试通知（真实 DBus 调用）
```

**崩溃看护的判据（写死在服务端，不是可配项）**：

| 判据 | 值 | 行为 |
| --- | --- | --- |
| 巡检周期 | 5s | 纯本地判定（PID 存活），不依赖健康检查，几十个服务也不会顶穿周期 |
| 崩溃窗口 | 60s | 窗口内的退出算作同一场事故 |
| 熔断阈值 | 3 次 | 第 3 次触发熔断：暂停自动重启 30s |
| 退避阶梯 | 0 / 2s | 窗口内第 1、2 次崩溃的自动重启延迟 |
| 自动停用 | 60s 内 2 次熔断 | 停用看护并落盘 `service.auto_disabled` 警告 |

**边界（AI 必须知道的，否则会误判行为）**：

- **只接管面板启动过的服务**。只在终端起、然后注册进来的服务，崩了不会被自动拉起 ——
  与「停止只停面板托管的进程组」是同一条边界。
- **用户「停止」过的服务永不回拉**。`stopRequested` 直接放行看护判定，停就是停。
- **手动启动会清零崩溃计数**。用户按了「启动」就是在说"再试一次"，
  留着旧账会让第一次崩溃就直接熔断。
- **守护化的服务（命令 fork 后自身退出）不进看护**：它没有可查的 PID，
  "端口不通"分不清是死了还是没起完。
- **跑在 `hx-app-svc-<name>.service` 里的服务先由 systemd 重启**（`Restart=on-failure`, 2s 后, 60s 内最多启动 5 次; webx 不在也照样）。
  看护每轮读 unit 的 MainPID, 跟到新进程并记 `service.systemd_restarted`; systemd 达到上限放弃后记 `service.systemd_gave_up`,
  这时才算一次崩溃, 走上表的熔断和退避。正常退出 (退出码 0) 不由 systemd 重启, 仍按上表处理。

**事件流是什么、不是什么**：它记的是**编排层动作**（启动 / 停止 / 崩溃重启 / 熔断 /
看护停用 / 通知结果 / 自启编排），每条都带服务端时间戳，落盘
`<数据目录>/ops/events-YYYY-MM-DD.jsonl`（一行一条 JSON）。**服务自己的 stdout 不在这里** ——
那在 `GET /api/services/<name>/logs`。两者刻意不互相复制：崩溃那一刻的日志常常没有时间戳，
只有事件流能回答「它是什么时候没的」。

`day=YYYY-MM-DD` 时从**磁盘**读那一天（服务端重启前的历史也在）；不传则读内存里最近 500 条。

**桌面通知**：走宿主桌面会话（DBus），不是浏览器 `Notification` ——
服务半夜崩掉时没人开着面板，浏览器的通知发不出去。通道是否可用由
`GET /api/ops/watchdog` 的 `notify` 字段如实报告；**发不出去不会中断自愈**，
失败原因会写进事件流（`notify.failed` / `notify.unavailable`）。

### 2.13 部署字段 / 重新部署 / 聚合快照 / 通知渠道 / 自启计划

全部是**新增**接口与可选字段, 旧接口的响应不变。

**注册项的可选部署字段** (`POST /api/services` 与 `PUT /api/services/:name` 都接受):

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `env` | `{ [变量名]: string }` | 无 | 追加给 preStart 与服务进程的环境变量; `PORT` 可覆盖, `HX_WEBX_SERVICE` 不可覆盖; 最多 64 项 |
| `preStart` | string | 无 | 每次启动前在 `workdir` 下执行 (如 `npm ci && npm run build`); 输出进服务日志; 非零退出则**不启动**并返回 502, 10 分钟超时; 看护的崩溃重启不跑它 |
| `stopTimeoutMs` | int 0-600000 | 停止 5000 / 杀死后复核 400 | 停止时 SIGTERM 到 SIGKILL 的宽限; 杀死后等进程退出的上限 |
| `readyTimeoutMs` | int 500-600000 | 8000 | 启动后等端口就绪的时长 |

这四个字段在 PUT 里**缺省 = 保留原值, `null` = 清除** (与其余字段的"缺省即清空"不同, 防止老客户端编辑一次就把 env 丢掉)。
读接口回的 `startCommand`, `preStart`, `env`, `run.command` 和进程 argv 一律脱敏, 带 agent token 或会话也一样: 名字以 key, token, secret, password, auth 一类结尾的值 (`AQB_API_KEY=...`, `--token ...`), URL 里的口令, `Bearer` 后的值和密钥形状的串换成 `[REDACTED]`。没有接口能读回原文。
把读到的值原样 PUT/POST 回来会保留原值; 改了这一项就整段重填真实内容, 留着 `[REDACTED]` 的改动返回 400。脱敏只防回显, 秘密仍应放 env 文件或 `.secrets/`, 不写进启动命令。

**重新部署** `POST /api/services/:name/redeploy`, 体 `{ "pull"?: boolean }`:
顺序是 `git pull --ff-only` (pull 为 true 时) → `preStart` → 停止 (仅面板托管且在跑时) → 启动。
构建在停止**之前**, 构建失败时旧实例继续服务。每步一条 `deploy.step` 事件, 结束一条 `deploy.finished`; 失败会按通知路由发 `deploy.failed`。
成功 200, 失败 502, 两种都带 `data`:

```json
{ "ok": true, "data": { "name": "demo", "ok": true, "commit": "a1b2c3d", "online": true,
  "steps": [ { "step": "pull", "ok": true, "durationMs": 820, "message": "已更新到 a1b2c3d" },
             { "step": "preStart", "ok": true, "durationMs": 15300, "message": "完成" },
             { "step": "stop", "ok": true, "durationMs": 300, "message": "..." },
             { "step": "start", "ok": true, "durationMs": 1200, "message": "已启动 (PID 123, 900ms 就绪)" } ] } }
```

**聚合快照** `GET /api/snapshot`: 面板一次拿全 (服务 + 运行态, 组汇总, 待关注计数, 看护汇总, 未读通知数, 服务端信息, 上次自启)。
带强 ETag, 请求头 `If-None-Match` 命中时回 **304 无体**。为了让 ETag 只在真变化时变, 行里不含 `uptimeSec` / `lastCheckedAt` / `recentLog` (用 `run.startedAt` 自己算运行时长, 日志走 `/logs`)。
`data` 形状: `{ version: 1, server, services[], groups[], attention: { failed, degraded, offline, circuitOpen, autoDisabled, total }, watchdog, notifications: { unread, lastReadAt, quietNow }, autostart: { enabled, planItems, lastBoot } }`。

**通知渠道与路由**:

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/notify/config` | `{ channels, rules, quietHours, quietNow, desktop }`; webhook 的 `url` 不返回, 只给 `urlMasked`, header 值一律 `***` |
| PUT | `/api/notify/config` | 体 `{ channels?, rules?, quietHours? }`, 缺省的部分不动; webhook 省略 `url` 或 header 值写 `***` 表示沿用已存的值; 校验失败 400 |
| POST | `/api/notify/channels/:id/test` | 经该渠道发一条测试 (不受路由/免打扰/限流影响); 成功 200, 失败 502 |
| GET | `/api/notify/center?limit=50` | `{ lastReadAt, unread, items }`, items 是 warn/error 事件 (不含 notify.* 与 deploy.step), 新的在前 |
| POST | `/api/notify/center/read` | 体 `{ until?: epochMs }`, 已读游标前移到 until (默认现在), 只进不退 |

渠道: `{ id: "desktop", type: "desktop", enabled }` 固定存在; webhook 是
`{ id, type: "webhook", name, enabled, url, method: "POST"|"PUT"|"GET", headers, bodyTemplate? }`。
`bodyTemplate` 是 JSON 文本, 可用 `{{title}} {{body}} {{level}} {{kind}} {{service}} {{at}} {{host}}` (按 JSON 字符串转义代入); url 里也可用占位符 (URL 编码代入)。例:

```json
{ "id": "ntfy", "type": "webhook", "url": "https://ntfy.sh/", "method": "POST", "headers": {},
  "bodyTemplate": "{\"topic\":\"my-topic\",\"title\":\"{{title}}\",\"message\":\"{{body}}\"}" }
{ "id": "tg", "type": "webhook", "url": "https://api.telegram.org/bot<TOKEN>/sendMessage", "method": "POST", "headers": {},
  "bodyTemplate": "{\"chat_id\":123456,\"text\":\"{{title}}\\n{{body}}\"}" }
```

路由规则 `{ kinds: ["*" | "service.*" | "service.circuit_open"...], minLevel: "info"|"warn"|"error", channels: [id...] }`, 命中任一规则即发往其渠道。
当前会被路由的 kind: `service.restarted`, `service.circuit_open`, `service.auto_disabled`, `deploy.failed`, `autostart.failed`。资源告警只进事件流, 不发通知。
免打扰 `quietHours: { enabled, start: "23:00", end: "07:00", timezone: "Asia/Shanghai", allowErrors }`: 时段内不发 (allowErrors 时 error 级照发), 但都记 `notify.skipped` 事件。
被每分钟上限丢掉的条数会在该渠道下一条送达的通知里附一行汇总。默认配置等于以前的行为: 一切发桌面。配置存 `data/notify.json` (0600)。

**自启计划**:

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/autostart/plan` | `{ version: 1, items: [{ kind: "group"|"service", name, delayMs, waitReady, readyTimeoutMs }] }` |
| PUT | `/api/autostart/plan` | 体 `{ items }`, 按顺序执行; group 项同时把该组的 `autostart` 标记设为 true, 不在计划里的组设为 false |
| GET | `/api/autostart/boots?limit=20` | 每次编排一份报告 (新的在前): `{ at, trigger, ok, durationMs, note, items: [{ kind, name, result, startedAt, durationMs, delayMs, ready, message, members }] }`, result 取 `started / skipped / failed / partial / not_ready / missing` |
| GET | `/api/autostart/host?refresh=1` | 宿主层: `{ inContainer, docker: { enabled }, container: { name, restartPolicy }, panelAutostart, ready, hints }`, 缓存 60s |

组上的 `autostart` 标记仍是"这个组开不开机自启"的唯一事实, 老的 `POST /api/groups` 改它照样生效; 计划只多管顺序, 延时, 等就绪, 以及单个服务项。
第一次读计划时按组的标记迁移, 之后重复读不会变。`waitReady` 为 true 时, 本项启动的成员要在 `readyTimeoutMs` (默认 30s) 内通过健康检查, 否则记 `not_ready`, 后面的项照常继续。
宿主层没就绪时 (Docker 没开机自启或容器 restart policy 不对), 在宿主上跑 `scripts/install-autostart.sh` (幂等, 不会重启容器)。

`GET /healthz` 不需要登录, 只回 `{ "ok": true }`, 给容器 HEALTHCHECK 用。

### 2.9 服务端信息

```
GET /api/info
```

返回版本、服务数量、`killEnabled` / `launchEnabled`、运行时长，以及**启动通道**：

```json
{
  "execMode": "container-nsenter",
  "execDetail": "容器内通过 nsenter(pid 1) 落到宿主，降权 uid=1000 gid=1000 HOME=/home/hx",
  "hostUid": 1000, "hostGid": 1000, "hostHome": "/home/hx",
  "dataDir": "/data"
}
```

`execMode` 为 `unavailable` 时说明面板无法启动服务，`execReason` 给出原因
（如缺 nsenter）。此时注册与代理照常可用。

另有两个字段给部署核对用：

```json
{
  "build": { "commit": "d93fb91" },
  "cgroupTrapped": ["hark2api"]
}
```

- `build.commit`：容器镜像构建时的完整提交号（CI 构建镜像时写入）；
  不是这样构建的镜像为 `null`。升级后先核对它，确认跑的是预期的代码。
- `cgroupTrapped`：仍在面板容器 cgroup 里的托管服务名。它们**会随面板重启或重建一起停**
  （通常是宿主当时没有 user bus）；事件流里同时有 `service.cgroup_trapped` 警告。
  修法是 user bus 可用后在面板里重启这些服务，面板不会自动替你重启。

### 2.9b 升级面板自己（宿主上）

- 升级用 `scripts/redeploy.sh [提交]`，**不要用 `docker compose up -d --build`**：镜像只在 CI 构建，脚本按提交拉 `ghcr.io/hengxin666/hx-webx:<sha>` 并核对 revision 再切换，
  `/healthz` 不过就回滚到上一个健康镜像；默认在独立的 `systemd --user` 单元里跑，
  日志 `~/.local/state/hx-webx/redeploy.log`。退出码：0 成功，1 新镜像失败已回滚，2 回滚也失败（交给守护继续拉）。
- 守护一条命令装好：`scripts/install-guard.sh`；日志 `~/.local/state/hx-webx/guard.log`。
- 要有意停掉面板（维护、排障）时先 `touch ~/.local/state/hx-webx/guard.disabled`，否则 30 秒内会被拉回；删掉该文件即恢复。

---

## 3. 前端代理（给用户用，也可给 AI 用）

- **代理地址**：`http://localhost:3000/proxy/<name>/<path?>/...`
- 任何方法（GET/POST/...）、任何子路径、请求体、Header 都会转发到
  `http(s)://<host>:<port>/<path>/...`
- 支持 WebSocket（如 `/proxy/name/ws` 升级请求）
- 目标不可达 → `502` + JSON 错误体

示例：注册了 `name=hx-llm`, `port=11434`, `path=/api`，
代理入口为 `http://localhost:3000/proxy/hx-llm/`，
则 `POST http://localhost:3000/proxy/hx-llm/api/chat` 会转发到
`http://127.0.0.1:11434/api/chat`。

> 说明：代理只剥离注册名这个前缀，其余 URL 路径原样转发到目标服务；
> 因此调用时请**自行带上服务的根路径前缀**（如 `/api/...`）。

### 3.1 只给登录会话的凭据头 (`sessionOnly`)

凭据库里 `type: header` 的条目可带 `sessionOnly: true`: 只有**口令登录会话**发起
(会话 Cookie 有效, 且不带 `Authorization` / `x-api-key`) 的代理请求会注入这个头;
其它请求 (agent token, 下游 Bearer, api key, 本机免登录) 一律不注入, 并剥掉客户端自带的同名头。
你 (AI) 经代理拿不到它, 带上同名头也会被剥掉。

HX-BCP 控制台靠它免解锁进人类通道 (`x-bcp-webx-human`, 值等于 `~/.bcp/webx.secret`):

```bash
uv run bcp-lane webx-issue   # 在 HX-BCP 的 packages/lane 下, 不回显密钥
jq -n --rawfile v ~/.bcp/webx.secret '{type:"header",name:"x-bcp-webx-human",value:($v|rtrimstr("\n")),sessionOnly:true}' \
  | curl -s -X PUT http://localhost:36000/api/credentials/hx-browser -H 'content-type: application/json' -d @-
```

---

## 4. curl 速查（开箱即用）

```bash
BASE=http://localhost:3000

# 1. 注册前查端口（铁律：先查后起）
curl -s "$BASE/api/ports/8080"

# 2. 注册服务
curl -s -X POST "$BASE/api/services" \
  -H 'Content-Type: application/json' \
  -d '{
    "name": "my-blog",
    "port": 8080,
    "host": "127.0.0.1",
    "healthPath": "/healthz",
    "description": "AI 起的博客",
    "source": "ai"
  }'

# 3. 列出所有服务（看 online）
curl -s "$BASE/api/services"

# 4. 通过代理访问（无需知道端口）
curl -s "$BASE/proxy/my-blog/"

# 5. 优雅终止
curl -s -X POST "$BASE/api/services/my-blog/kill" \
  -H 'Content-Type: application/json' \
  -d '{"signal":"SIGTERM"}'

# 6. 强制杀死并移除
curl -s -X POST "$BASE/api/services/my-blog/kill" \
  -H 'Content-Type: application/json' \
  -d '{"signal":"SIGKILL"}'

# 7. 只注销不移除进程
curl -s -X DELETE "$BASE/api/services/my-blog"

# 8. 面板启动（需注册时带了 workdir + startCommand）
curl -s -X POST "$BASE/api/services/my-blog/start" \
  -H 'Content-Type: application/json' -d '{}'

# 9. 看日志尾部
curl -s "$BASE/api/services/my-blog/logs?tail=100"

# 10. 面板停止（只停面板启的进程组；保留注册）
curl -s -X POST "$BASE/api/services/my-blog/stop" \
  -H 'Content-Type: application/json' -d '{"signal":"SIGTERM"}'

# 11. 建服务组（顺序 = 启动顺序；成员必须已注册；autostart 决定开机是否一起起）
curl -s -X POST "$BASE/api/groups" \
  -H 'Content-Type: application/json' \
  -d '{"name":"myproj","title":"我的项目","members":["my-blog-api","my-blog"],"autostart":true}'

# 12. 一键启动整组（串行，逐个等端口就绪）
curl -s -X POST "$BASE/api/groups/myproj/start" \
  -H 'Content-Type: application/json' -d '{}'

# 13. 一键关闭整组（反序）
curl -s -X POST "$BASE/api/groups/myproj/stop" \
  -H 'Content-Type: application/json' -d '{}'

# 14. 看服务组聚合状态
curl -s "$BASE/api/groups"

# 15. 自启动：看实现方式 + 上次编排结果
curl -s "$BASE/api/autostart"

# 16. 现在就跑一轮自启编排（验证配置，不改配置）
curl -s -X POST "$BASE/api/autostart/run" \
  -H 'Content-Type: application/json' -d '{}'

# 17. 删组（只删编排，不动进程）
curl -s -X DELETE "$BASE/api/groups/myproj"

# 18. 一次拿全面板状态 (带 ETag, 没变化回 304)
curl -s -i "$BASE/api/snapshot" -H 'If-None-Match: "<上次的 ETag>"'

# 19. 重新部署: git pull, preStart, 重启
curl -s -X POST "$BASE/api/services/my-api/redeploy" -H 'content-type: application/json' -d '{"pull":true}'

# 20. 看最近几次开机自启报告
curl -s "$BASE/api/autostart/boots?limit=5"
```

---

## 5. AI 行为准则（务必遵守）

1. **注册前必查端口**：`GET /api/ports/<port>`，`used=true` 时换端口或先处理占用方；
   不要盲目重试启动。
2. **启动成功才算数**：先确认你的服务真的能响应（本地 `curl` 一下），再注册；
   注册时带上准确的 `healthPath`，让面板在线状态可信。
3. **随机端口处理**：若服务监听 `0.0.0.0:0`（随机端口），先解析出实际端口再注册。
4. **用完要清理**：
   - 还想留着进程 → `DELETE /api/services/:name` 注销
   - 不要了 → `POST .../kill` 带 `"signal":"SIGKILL"` 杀进程，**再** `DELETE` 注销
     （2026-10-11 起 kill 不再顺手删注册项：杀进程与移除注册是两个动作）
5. **同名覆盖更新**：配置变化直接重新 `POST`，不用先删。
6. **TTL 用法**：临时代理/一次性任务，注册时给 `ttlMs`（如 `3600000` = 1 小时），
   到期自动下线，避免注册表堆积僵尸条目。
7. **错误处理**：`ok:false` 时读 `error` 字段；404 = 服务不存在，409 类冲突会以 400 返回。
8. **要反复起停的服务，优先交给面板托管**：注册时带 `workdir` + `startCommand`，
   之后重启一律用 `POST /api/services/:name/start`，别自己再拼一遍启动命令 ——
   面板会做端口就绪判断、日志落盘与运行态记录，你自己起的话面板看不到、也停不掉。
9. **停自己起的服务**：如果不是通过 `/start` 起的，就别调 `/stop`（会被拒绝，这是设计如此）；
   用 `DELETE` 注销，或确实要按端口清理时用 `/kill`。
10. **别把长驻服务交给面板**：面板启动的进程与容器同属一个 cgroup，
    `docker restart` 会把它们一起带走。长期在线的服务请用 systemd 等机制自托管，
    面板只当"临时起停 + 看日志"的门面。（例外：勾了「开机自启」的服务组会在面板
    每次起来时被重新拉起，见 §2.11 —— 但那是"跟着面板复活"，不是独立存活。）
11. **多服务项目一律用服务组，不要连调 N 次 `/start`**：逐个调会丢掉**顺序**这个语义，
    而且失败时你拿不到一份统一的逐条结果。用 `POST /api/groups/<组名>/start`，
    里面每个成员的成败都在 `items` 里。
12. **别把 `skipped` 当失败**：组动作里 `skipped` 的含义是「无需动作」（已在跑 /
    端口被别人占着 / 不是面板启动的），它是 `ok:true`。只有 `failed` 才是真的失败。

## 6. 常见问题

- **Q：查询端口说空闲，但启动还是 EADDRINUSE？**
  A：注册表只包含通过 HX-Webx 注册的服务，系统级进程靠 lsof 探测；
  偶尔存在探测盲区，以实际启动结果为准。
- **Q：kill 提示「未找到占用端口的进程」？**
  A：服务已停止或监听在其它地址（如 `::` 与 `0.0.0.0` 差异）；此时用 `DELETE` 注销即可。
- **Q：面板显示离线但服务其实在跑？**
  A：健康检查默认打 `healthPath`（默认 `/`）；若服务根路径返回 4xx/超时，请注册时指定
  正确的 `healthPath`。
- **Q：点「启动」提示"当前环境无法启动"？**
  A：读 `GET /api/info` 的 `execMode`/`execReason`。容器形态需要容器内有 `nsenter`、
  宿主上有 `setpriv`，并配好 `HX_WEBX_HOST_UID/GID/HOME`。
- **Q：启动成功但马上变"已退出"？**
  A：看面板「日志」或启动失败返回里的日志尾巴。最常见的是命令依赖没装（`uv` 报缺依赖）、
  路径写错、或前端构建没跑。**别改成"启动后自己再起一遍"** —— 那样面板的托管记录就失真了。
- **Q：服务是我自己在终端起的，面板「停止」是灰的？**
  A：设计如此。面板只停自己启动的进程组，避免误杀。要用面板管理就注销后用
  `/start` 重起；只想清理这一次就用 `/kill`（按端口）。
