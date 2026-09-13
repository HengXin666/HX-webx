# HX-Webx · 本地服务发现与注册中心

> 把散落在你机器上的本地服务统一管起来：**AI / 脚本 / 你自己**都可以把服务端口注册进来，
> 浏览器里一眼看到谁在线、一键打开/代理访问、一键**终止**甚至**强制杀死**。
> 再也不用记「那个服务跑在哪个端口」了。

---

## 它解决什么问题

| 场景 | 以前 | 有了 HX-Webx |
| --- | --- | --- |
| AI 帮你起了个服务 | 不知道起了没、在哪个端口 | AI 注册后你直接在面板看到，还能复制代理地址 |
| 端口冲突 | 起服务报 EADDRINUSE，慢慢排查 | 先查 `GET /api/ports/:port`，占用方一目了然 |
| 服务太多记不住 | 到处翻终端/日志找端口 | 注册中心统一发现，带在线状态 |
| 想停掉一个服务 | 手动找 PID 去 kill | 面板一键「终止」，或「杀死」彻底清掉 |
| 服务端口是临时随机分配的 | 无从得知 | 服务端 `0.0.0.0:0` 拿到端口后注册到中心即可 |

## 核心能力

- **注册中心**：`POST /api/services` 注册/更新服务（名称、主机、端口、协议、路径、健康检查路径、TTL 等）
- **项目路径与启动命令**（2026-09-13 新增）：注册时可选带 `workdir`（项目根绝对路径）与
  `startCommand`（在 workdir 下执行的启动命令）。卡片上会显示这两项，并提供
  **「VSCode」一键打开目录**、「复制路径」、「复制启动命令」、「复制完整命令」（`cd <dir> && <cmd>`）。
  这样面板既是"服务发现"，也是"我该去哪里改、怎么重新起来"的答案。
- **服务发现**：`GET /api/services` 列出全部服务 + 实时在线状态（每 3 秒轮询健康检查）
- **前端代理**：`/proxy/<name>/...` 直接反向代理到目标服务，无需记住端口
- **端口查询**：`GET /api/ports/:port` 查询某端口被哪些注册服务/系统进程占用（AI 注册前避让）
- **终止 / 杀死**：`POST /api/services/:name/kill`
  - `SIGTERM`：优雅终止，进程收到信号自行收尾
  - `SIGKILL`：强制杀死（并自动从注册表移除，最彻底）
- **TTL 自动下线**：临时服务可带存活期限，到期自动从列表消失
- **数据持久化**：注册信息落盘 `data/registry.json`，重启不丢

## 快速开始

```bash
# 0. 依赖：Node.js >= 20

# 1. 安装依赖
npm run setup

# 2. 构建前端
npm run build

# 3. 启动（默认 http://localhost:3000，自动打开浏览器）
npm start
```

或开发模式（前端热更新）：

```bash
npm run dev:server   # 终端 1：服务端 http://localhost:3000
npm run dev:web      # 终端 2：前端 http://localhost:5173（自动代理 API）
```

### 环境变量（server/.env.example）

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 服务端监听端口 |
| `OPEN_BROWSER` | `true` | 启动时自动打开浏览器 |
| `KILL_ENABLED` | `true` | 设为 `false` 可禁用 kill 接口 |
| `HX_WEBX_DATA_DIR` | `<项目根>/data` | 注册表数据目录 |

## Docker 部署

> **关键：必须用 host 网络 + 宿主 PID 命名空间运行。** HX-Webx 的核心是管理宿主机上的
> 本地服务——发现端口、前端代理、终止/杀死 AI 起的进程。缺一不可：

- `network_mode: host` —— 共享宿主网络栈，才能探测宿主端口占用、代理直达宿主服务
- `pid: host` + `privileged` —— 容器内的 `kill`/`lsof` 才能作用到宿主进程

```bash
# 构建并后台启动（已提供 docker-compose.yml 与 Dockerfile）
docker compose up -d --build

# 查看
docker compose ps
docker logs -f hx-webx

# 停止 / 卸载
docker compose down            # 保留数据卷
docker compose down -v         # 连数据卷一起删（注册表将被清空）
```

- 容器启动后访问 **http://localhost:36000**（host 网络直通，compose 注入 PORT=36000 避开宿主 3000）
- 注册表持久化在 `hx-webx_hx-webx-data` 卷（`HX_WEBX_DATA_DIR=/data`）；容器重建不丢
- 已实测：**容器内 API 可发现、代理并 SIGKILL 杀掉宿主上的服务进程**

## 给 AI 的接入文档

**→ [docs/AI-INTEGRATION.md](docs/AI-INTEGRATION.md)**

包含完整的 API 速查、注册流程、端口避让策略、终止/杀死语义、以及可直接使用的
`curl` 示例。请 AI 在接入时先读这份文档。

## 项目结构

```
HX-webx/
├── server/                 # Node + Express + TypeScript 服务端
│   └── src/
│       ├── index.ts        # 入口：静态前端 + API + 代理
│       ├── registry.ts     # 注册中心（JSON 落盘）
│       ├── health.ts       # 健康检查监控（在线状态）
│       ├── processUtils.ts # 端口查进程 / kill / 健康检查 / 开浏览器
│       └── routes/
│           ├── api.ts      # /api 注册发现接口
│           └── proxy.ts    # /proxy 前端代理
├── web/                    # React + TypeScript + Vite 前端面板
│   └── src/
│       ├── App.tsx         # 主面板
│       ├── components/     # 服务卡片 / 注册弹窗 / 端口查询面板
│       ├── hooks/          # useServices / useToast
│       └── styles.css      # 深色主题
├── docs/AI-INTEGRATION.md  # AI 接入文档
└── data/                   # 运行数据（registry.json，gitignore）
```

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/services` | 服务列表（含在线状态） |
| GET | `/api/services/:name` | 单个服务详情 |
| POST | `/api/services` | 注册 / 更新服务 |
| DELETE | `/api/services/:name` | 注销（不杀进程） |
| POST | `/api/services/:name/kill` | 终止 / 杀死进程 |
| GET | `/api/ports/:port` | 查询端口占用 |
| GET | `/api/info` | 服务端信息 |
| GET/POST/... | `/proxy/:name/*` | 反向代理到注册服务 |

## 设计说明

- **在线状态**：每 3 秒由面板轮询触发批量健康检查（服务端带 3 秒冷却 + 并发合并），
  失败连续计数，卡片变灰、黄点警示。
- **代理**：基于 `http-proxy-middleware`，支持 WebSocket 透传；代理失败会反馈给健康监控。
- **杀死语义**：`kill` 先按端口反查 PID（lsof / fuser / netstat 自动适配），
  `SIGKILL` 成功后自动从注册表移除，确保「杀掉就是彻底干净」。
- **安全边界**：默认绑定 `localhost`，仅本机访问；killing 由本机用户权限决定。
