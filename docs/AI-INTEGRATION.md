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
   这样用户可以在面板上直接「启动 / 停止 / 看日志」，你也不必每次重新起一遍（见 §2.6）。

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
  "ttlMs": 0
}
```

- 仅 `name`、`port` 必填；其余可选。
- `workdir` 必须是**宿主绝对路径**（不是容器内路径）；填了 `workdir` + `startCommand`
  之后，面板卡片上才会出现可用的「启动」按钮（见 §2.6）。
- **同名重复注册 = 更新**（覆盖配置，`createdAt` 保留）
- 注册后服务端会立即做一次健康检查
- 成功返回完整服务视图（含 `online` 等运行态）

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
| `SIGKILL` | 强制杀死：直接干掉进程，**并自动从注册表移除** | 服务卡死/不需要了，彻底清理 |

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
   - 不要了 → `POST .../kill` 带 `"signal":"SIGKILL"`，进程与注册一并清除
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
    面板只当"临时起停 + 看日志"的门面。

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
