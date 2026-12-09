<p align="center">
  <img src="docs/assets/readme/banner.svg" width="100%" alt="HX-Webx: 单机本地服务部署监控平台">
</p>

<p align="center">
  <a href="https://github.com/HengXin666/HX-webx/actions/workflows/gates.yml"><img src="https://github.com/HengXin666/HX-webx/actions/workflows/gates.yml/badge.svg" alt="gates"></a>
  <img src="https://img.shields.io/badge/Node-%E2%89%A520-3fb950?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node >= 20">
  <img src="https://img.shields.io/badge/React-19-58c4ff?style=flat-square&logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.7">
  <img src="https://img.shields.io/badge/UI-HX--UI-ff88ff?style=flat-square" alt="HX-UI">
  <img src="https://img.shields.io/badge/Docker-Compose-bc8cff?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
</p>

<p align="center">
  <b>一台机器上跑着的本地服务, 在一个低占用的面板里部署, 盯住, 开机拉起</b><br>
  <sub>AI 和脚本能自助注册端口, 你在浏览器里一眼看清谁在线, 谁挂了, 谁吃内存</sub>
</p>

<p align="center">
  <a href="#定位">定位</a> ·
  <a href="#功能">功能</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#开机自启动">开机自启动</a> ·
  <a href="#资源占用">资源占用</a> ·
  <a href="#配置">配置</a> ·
  <a href="#ai-与脚本接入">AI 接入</a> ·
  <a href="#架构">架构</a>
</p>

---

## 定位

HX-Webx 是**单机本地服务部署监控平台**, 管的是 "这台机器上那一堆自己起的服务": 开发中的前后端, 小工具, 代理, 爬虫, AI 帮你起的临时服务

它不是集群编排, 也不替代 systemd; 它回答三个问题:

- **部署**: 这个服务在哪个目录, 用什么命令起, 一键起停, 改完一键重新部署
- **监控**: 谁在线, 谁崩了自动拉起, 各自吃多少内存, CPU 和流量, 出事有通知
- **自启动**: 机器重启后, 该起的服务按顺序自己起来, 并留一份这次开机的报告

前提是面板本身足够轻: 常驻在后台的东西不能比它管的服务还重

## 截图

真实运行中的面板, 这台机器上注册了 42 个服务

<table>
  <tr>
    <td width="50%"><img src="docs/assets/readme/screens/overview-dark.webp" alt="总览: 需要处理的事, 运行状态, 服务组"></td>
    <td width="50%"><img src="docs/assets/readme/screens/services-light.webp" alt="服务列表: 按状态筛选, 每张卡一个主操作"></td>
  </tr>
  <tr>
    <td align="center">总览</td>
    <td align="center">服务</td>
  </tr>
  <tr>
    <td><img src="docs/assets/readme/screens/services_hark2api_overview-dark.webp" alt="服务详情: 访问地址, 部署信息, 状态"></td>
    <td><img src="docs/assets/readme/screens/monitor_resources-dark.webp" alt="资源监控: CPU, 内存, 流量曲线与逐服务占用"></td>
  </tr>
  <tr>
    <td align="center">服务详情 <code>/services/:name/overview</code></td>
    <td align="center">资源监控</td>
  </tr>
  <tr>
    <td><img src="docs/assets/readme/screens/autostart-light.webp" alt="自启动: 开机自启的服务组与上次编排报告"></td>
    <td></td>
  </tr>
  <tr>
    <td align="center">自启动</td>
    <td></td>
  </tr>
</table>

## 功能

已可用的功能不带标记; 标 🚧 的是 [#2](https://github.com/HengXin666/HX-webx/issues/2) 与 [#3](https://github.com/HengXin666/HX-webx/issues/3) 正在做的这一版

### 部署

- **注册中心**: `POST /api/services` 注册名称, 主机, 端口, 健康检查路径, TTL 等; 端口查询 `GET /api/ports/:port` 让 AI 起服务前先避让
- **面板起停**: 注册项带 `workdir` + `startCommand` 就能在面板上启动, 停止, 看日志; 以端口探通为就绪判据; 停止只作用于面板自己拉起的进程组, 你手起的服务它不碰
- **终止与杀死**: 按端口反查进程, `SIGTERM` 或 `SIGKILL`; 杀进程不删注册项, 卡片留着, 可以直接再启动
- **可编辑**: 改端口, 命令, 描述只改声明, 不动进程
- 🚧 **部署字段**: 注册项可选 `env`, `preStart`, 停止与就绪超时
- 🚧 **一键重新部署**: 可选 `git pull`, 跑 `preStart`, 再重启, 整个过程记入事件流

### 监控

- **在线状态**: 批量健康检查; `localhost`, `127.0.0.1`, `::1` 双栈自动探测 (Vite 只听 `[::1]` 也能识别)
- **崩溃看护**: 面板托管的服务异常退出后自动重启; 60 秒内连崩 3 次熔断冷却, 反复熔断自动停用并告警; 标为基建的服务永不放弃
- **资源监控**: 直读 `/proc` 采整棵进程树的常驻内存与 CPU, `ss` 按 socket 统计上下行流量, 超阈值写告警事件
- **事件流**: 启动, 停止, 崩溃, 熔断, 通知结果逐条落盘, 按天, 级别, 服务回看
- **服务图标**: 自动发现每个服务自己的 favicon, 找不到用首字母占位

### 通知与提醒

- **桌面通知**: 崩溃, 熔断, 停用时走宿主桌面会话直接弹系统通知, 不依赖浏览器开着
- **定时提醒**: 比如每 40 分钟提醒喝水; 必须手动关闭, 音效, 内容, 图标都可配
- 🚧 **通知渠道与路由**: 桌面 + 通用 webhook, 按规则路由, 免打扰时段, 被限流的消息汇总成一条
- 🚧 **通知中心**: 面板内未读数与已读游标, 一键测试发送

### 服务组与自启动

- **服务组**: 把一个项目的前端 + 后端编成一组, 一键按序启动 (逐个等端口就绪), 反序停止
- **服务组自启动**: 面板起来后按组拉起标了自启的服务; 已有人在跑的端口记为跳过, 不抢开机
- 🚧 **单个服务自启动**: 不建组也能单独开机自启
- 🚧 **自启计划**: 顺序, 延时, 等就绪; 每次开机生成一份自启报告; 面板直接显示宿主层状态 (Docker 是否 enabled, restart policy)

### 认证与反向代理

- **本地统一认证**: 面板自己有登录, 脚本用 `Authorization: Bearer <agentToken>`; 能访问端口不再等于能在宿主上执行命令
- **凭据代填**: 下游服务各有各的认证 (Bearer, Basic, 表单 Cookie), 由反代侧代填, 在面板登录一次即可
- **反向代理**: `/proxy/<name>/...` 直达注册服务, 支持 WebSocket

### 面板

- 每个视图都有自己的 URL, 深链接, 硬刷新, 前进后退都能用
- 前端只用 [HX-UI](https://github.com/HengXin666/HX-UI) 组件
- 🚧 **侧栏信息架构**: 侧栏 + 顶栏外壳, 视图, 弹窗, 选中服务, 筛选全部进 URL
- 🚧 **服务详情页**: `/services/:name/{overview|logs|config|resources|events}`
- 🚧 **省资源的数据层**: 聚合快照接口 `GET /api/snapshot` 带 ETag/304; 标签页隐藏时暂停轮询, 请求去重

## 快速开始

HX-Webx 要管宿主上的进程, 所以容器必须用宿主网络和宿主 PID 命名空间运行 (`network_mode: host`, `pid: host`, `privileged`), compose 里已经写好

```bash
git clone https://github.com/HengXin666/HX-webx.git && cd HX-webx
docker compose up -d --build
```

- 打开 <http://localhost:36000>
- 首次启动会生成管理员口令, 打印在 `docker logs hx-webx` 里, 同时写进数据卷的 `INITIAL-PASSWORD.txt` (读完删掉)
- 脚本用的 agent token 写到宿主 `~/.hxwebx/agent-token`
- 前端依赖 HX-UI 的本地副本: 构建前把 `docker-compose.yml` 里 `additional_contexts.hxui` 指向你的 HX-UI 目录

不用 Docker 也能直接跑 (Node >= 20), 默认端口 3000:

```bash
npm run setup && npm run build && npm start
```

开发模式: `npm run dev:server` + `npm run dev:web` (Vite 把 `/api` 与 `/proxy` 代理到 3000)

## 开机自启动

开机链路有两层, 缺一层就不会发生:

```
机器开机
 └─ systemd 拉起 Docker              (docker 服务需要 enabled)
     └─ 容器 hx-webx 自动启动         (restart: unless-stopped)
         └─ 面板就绪后后台编排        (不挡面板可用, 开机有宽限期)
             └─ 按顺序拉起标了自启的服务, 逐个等端口就绪
```

从下往上排查:

```bash
systemctl is-enabled docker                                       # 应为 enabled
docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' hx-webx    # 应为 unless-stopped
curl -s localhost:36000/api/autostart -H "Authorization: Bearer $(cat ~/.hxwebx/agent-token)"
```

面板的自启动视图里能看到实现方式, 会自启的服务, 上一次编排的逐条结果, 还能 "现在跑一轮" 验证配置, 不用重启容器

注意: 面板拉起的进程与容器同属一个 cgroup, `docker restart` 会一起带走它们, 重启后由自启编排重新拉起; 需要完全独立存活的服务仍应交给 systemd

## 资源占用

面板自身 (node 进程) 实测:

| 指标 | 数值 |
|---|---|
| 常驻内存 (RSS) | 约 121 MB |
| 空闲 CPU | 约 0.3% |
| 流量采样 `ss -tinp` 单次 | 约 17 ms |

降占用的做法:

- 看护巡检只做本地 PID 判定, 不发 HTTP; 停止态的服务不再探活
- 资源采样只采面板托管且在跑的服务, 最近一小时存成环形缓冲
- 🚧 聚合快照接口 + ETag/304, 标签页隐藏时暂停轮询, 资源历史降低写盘频率, 日志与事件按保留期清理, 轮询请求不进访问日志

可以用 `HX_WEBX_RESOURCES=false`, `HX_WEBX_WATCHDOG=false` 关掉不需要的部分

## 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `3000` (compose 里 `36000`) | 监听端口 |
| `OPEN_BROWSER` | `true` | 启动时打开浏览器, 容器里设 `false` |
| `KILL_ENABLED` | `true` | `false` 禁用终止 / 杀死接口 |
| `HX_WEBX_DATA_DIR` | `<项目根>/data` | 注册表, 运行态, 日志, 事件的目录 |
| `HX_WEBX_HOST_UID` / `HX_WEBX_HOST_GID` | `1000` | 面板启动服务时降权到的宿主用户 |
| `HX_WEBX_HOST_HOME` | 宿主用户的家目录 | 注入给子进程的 `HOME`, `setpriv` 不会自动改它 |
| `HX_WEBX_HOST_PID` | `1` | 宿主 init 的 PID, `pid: host` 下恒为 1 |
| `HX_WEBX_AUTH` | `on` | `off` 关闭门禁, 只用于排障, 启动时会显著告警 |
| `HX_WEBX_AUTH_USER` | `admin` | 管理员用户名 |
| `HX_WEBX_AUTH_PASSWORD` | 随机生成 | 显式指定管理员口令 |
| `HX_WEBX_HOST_TOKEN_PATH` | `~/.hxwebx/agent-token` (宿主) | agent token 写到哪里 |
| `HX_WEBX_AUTOSTART` | `true` | `false` 完全关掉自启编排 |
| `HX_WEBX_AUTOSTART_SELF` | `0` | 是否允许把面板自己当成可自启的服务 |
| `HX_WEBX_SELF_SERVICE` | 空 | 显式指定哪个注册名是面板自己 |
| `HX_WEBX_WATCHDOG` | `true` | `false` 关闭崩溃看护 |
| `HX_WEBX_RESOURCES` | `true` | `false` 关闭资源监控 |

## AI 与脚本接入

**→ [docs/AI-INTEGRATION.md](docs/AI-INTEGRATION.md)**: 接口速查, 注册流程, 端口避让, 起停与杀死语义, 服务组, 可直接复制的 `curl`

最短的接入流程:

```bash
TOKEN=$(cat ~/.hxwebx/agent-token)
curl -s localhost:36000/api/ports/8080 -H "Authorization: Bearer $TOKEN"     # 先查端口
curl -s -X POST localhost:36000/api/services -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"my-api","port":8080,"workdir":"/path/to/proj","startCommand":"npm start"}'
```

## 架构

```
浏览器 ──> 面板 (React + HX-UI) ──> /api ─┐
AI / 脚本 ──────── Bearer token ──> /api ─┤
                                          ├─ 注册表 / 服务组 / 运行态   data/*.json
                                          ├─ 起停: nsenter 进宿主命名空间 + setpriv 降权
                                          ├─ 看护 / 健康检查 / 资源与流量采样
                                          ├─ 事件流 + 通知 (桌面, 提醒)
                                          └─ /proxy/<name>/* 反代 + 凭据代填 ──> 本地服务
```

| 路径 | 作用 |
|---|---|
| `server/` | Node + Express + TypeScript 服务端 |
| `web/` | React 19 + Vite + HX-UI 面板 |
| `docs/AI-INTEGRATION.md` | 给 AI 与脚本的接入手册 |
| `.agents/notes/` | 决策记录: 每个设计为什么是这个形状, 放弃了什么 |

开发命令和协作约定见 [AGENTS.md](AGENTS.md)
