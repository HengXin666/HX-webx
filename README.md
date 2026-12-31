<p align="center">
  <img src="docs/assets/hero.svg" width="100%" alt="HX-Webx 单机本地服务部署监控平台: 本地并行跑十几个项目, 用名字找服务, 不用记端口; 看板娘戴着耳麦, 把带名牌的网线一根根插进端口排, 端口上跳着心跳">
</p>

<p align="center">
  <a href="https://github.com/HengXin666/HX-webx/actions/workflows/gates.yml"><img src="https://github.com/HengXin666/HX-webx/actions/workflows/gates.yml/badge.svg" alt="gates"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/HengXin666/HX-webx?style=flat-square" alt="License"></a>
  <img src="https://img.shields.io/badge/Node-%E2%89%A520-3fb950?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 20+">
  <img src="https://img.shields.io/badge/React-19-58c4ff?style=flat-square&logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.7">
  <img src="https://img.shields.io/badge/UI-HX--UI-ff88ff?style=flat-square" alt="HX-UI">
  <img src="https://img.shields.io/badge/Docker-Compose-bc8cff?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
</p>

<p align="center">
  <b>本地开发并行跑十几个项目, 各占各的高位端口, 不用记端口</b><br>
  <sub>Agent 把服务挂到高位端口上并注册一个名字, 你用名字找到它; 起停, 看护, 监控, 开机自启都在同一个面板里</sub>
</p>

<p align="center">
  <img src="docs/assets/readme/screens/overview-dark.webp" width="49%" alt="深色总览: 需要处理的事, 运行状态, 服务组">
  <img src="docs/assets/readme/screens/services-light.webp" width="49%" alt="浅色服务列表: 按状态筛选, 每张卡一个主操作">
</p>

<p align="center">
  <a href="#-为什么要它">为什么要它</a> ·
  <a href="#-给-agent-的三条命令">Agent 接入</a> ·
  <a href="#-截图">截图</a> ·
  <a href="#-亮点">亮点</a> ·
  <a href="#-架构">架构</a> ·
  <a href="#-快速开始">快速开始</a> ·
  <a href="#-开机自启动">开机自启动</a> ·
  <a href="#-资源占用">资源占用</a> ·
  <a href="#-配置">配置</a> ·
  <a href="#-路线图">路线图</a> ·
  <a href="#-参与贡献">参与贡献</a>
</p>

---

## 💡 为什么要它

每个 Agent 起服务都用同一组默认端口: 3000, 5173, 8080; 两个项目一起开发, 第二个就 `EADDRINUSE`; 换个端口能起来, 过两天谁也记不住 `28317` 是哪个项目

HX-Webx 管的就是这件事:

- **并行不打架**: 本地同时开发多个项目, 每个 Agent 起的服务都落在自己的高位端口上, 不碰常用服务, 也不碰别人的
- **端口异化**: 约定 Agent 不用 3000 / 5173 / 8080 这类默认端口, 起服务前先问面板这个端口有没有人占
- **用名字, 不用端口**: 服务注册成 `my-api`, 之后 `/proxy/my-api/` 直达, 服务列表里一眼看到它在哪个目录, 哪个端口, 在不在线
- **Agent 只需要知道面板在**: 把面板的接入提示词或 [接入文档](docs/AI-INTEGRATION.md) 交给 Agent, 它自己查端口, 注册; 临时服务带 TTL 到期自动下线, 长期服务注册成可一键起停的托管服务

作者这台机器上注册了 42 个服务, 没有一个占着 3000, 5173 或 8080

## 🤖 给 Agent 的三条命令

面板在 Docker 部署时是 `http://localhost:36000`, 不用 Docker 直接跑时是 `http://localhost:3000`; 脚本和 Agent 用宿主上的 `~/.hxwebx/agent-token` 认证

```bash
TOKEN=$(cat ~/.hxwebx/agent-token); H="Authorization: Bearer $TOKEN"

# 1. 选一个高位端口, 先问有没有人占 (注册表 + 系统进程都查)
curl -s localhost:36000/api/ports/28420 -H "$H"          # data.used=false 才用

# 2. 服务起来后注册; 临时服务带 ttlMs, 长期服务带 workdir + startCommand 交给面板托管
curl -s -X POST localhost:36000/api/services -H "$H" -H 'Content-Type: application/json' \
  -d '{"name":"my-api","port":28420,"healthPath":"/healthz","ttlMs":3600000}'

# 3. 之后只用名字
curl -s localhost:36000/proxy/my-api/
```

背后的机制:

| 说法                | 实际做的事                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 端口避让            | `GET /api/ports/:port` 同时查注册表和宿主上监听该端口的进程, 返回 `used`, 占用的服务和进程; 面板里也有 `/monitor/ports` 可以手查   |
| 临时挂载            | 注册时带 `ttlMs`, 距上次注册超过 TTL 自动移除注册项, 代理随之 404, 同名再 POST 一次就续期; 不带或为 0 即长期                       |
| 长期托管            | 带 `workdir` + `startCommand` 的注册项能在面板上起停, 看日志, 崩溃自动拉起, 开机自启                                               |
| 用名字访问          | `/proxy/<name>/...` 反代到注册的主机和端口, 支持 WebSocket; `GET /api/services` 列出全部服务和在线状态                             |
| 让 Agent 知道这一切 | 面板 `设置 → AI 接入` (`/settings/ai`) 和服务页都能一键复制接入提示词; 完整契约在 [docs/AI-INTEGRATION.md](docs/AI-INTEGRATION.md) |

面板不替你分配端口: 选哪个高位端口由 Agent 决定, 面板负责告诉它这个端口是否空着, 并记住它是谁的

下面是这三条命令的真实输出: 在容器里从源码起面板 (空数据目录), 本机起一个 `my-api` 再注册, 之后只用名字访问

<p align="center">
  <img src="docs/assets/terminal.svg" width="100%" alt="终端: 查端口 28420 空着, 注册 my-api 带 ttlMs, 经 /proxy/my-api/ 拿到 hello from my-api, 再查端口已被 my-api 占用且在线">
</p>

## 📸 截图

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
    <td width="50%"><img src="docs/assets/readme/screens/services_hark2api_overview-dark.webp" alt="服务详情: 访问地址, 部署信息, 状态"></td>
    <td width="50%"><img src="docs/assets/readme/screens/monitor_resources-dark.webp" alt="资源监控: CPU, 内存, 流量曲线与逐服务占用"></td>
  </tr>
  <tr>
    <td align="center">服务详情 <code>/services/:name/overview</code></td>
    <td align="center">资源监控</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/readme/screens/autostart-light.webp" alt="自启动计划: 按顺序拉起服务组与单个服务, 逐项延时与等就绪"></td>
    <td width="50%"><img src="docs/assets/readme/screens/notifications-light.webp" alt="通知渠道: 桌面通知, webhook 模板与发送记录"></td>
  </tr>
  <tr>
    <td align="center">自启动计划 <code>/autostart/plan</code></td>
    <td align="center">通知渠道 <code>/notifications/channels</code></td>
  </tr>
</table>

## ✨ 亮点

<p align="center">
  <img src="docs/assets/features.svg" width="100%" alt="九张特性卡: 端口避让, 一键起停与重新部署, 崩溃看护, 逐服务资源监控, 通知与提醒, 自启计划与开机报告, 低占用, 深链接, 认证与反向代理">
</p>

<details>
<summary>每一项的细节</summary>

### 一键起停与重新部署

- **托管起停**: 在 `workdir` 下执行 `startCommand`, 以端口探通为就绪判据; 停止只作用于面板自己拉起的进程组, 你在终端手起的服务它不碰
- **部署字段**: 注册项可带 `env`, `preStart` (如 `npm ci && npm run build`), 停止与就绪超时
- **一键重新部署**: 可选 `git pull --ff-only`, 跑 `preStart`, 再重启; 构建在停止之前, 构建失败时旧实例继续服务; 每一步的结果都记进事件流
- **服务组**: 前端 + 后端编成一组, 按序启动并逐个等就绪, 反序停止
- **终止与杀死**: 按端口反查进程发 `SIGTERM` 或 `SIGKILL`; 杀进程不删注册项, 卡片留着, 可以直接再启动

### 崩溃看护

- 面板托管的服务异常退出后自动重启; 60 秒内连崩 3 次熔断冷却, 反复熔断自动停用看护并告警
- 用户点过 "停止" 的服务永不回拉; 标为基建的服务永不放弃
- 启动, 停止, 崩溃, 熔断, 部署, 通知结果逐条落盘成事件流, 按天, 级别, 服务回看

### 逐服务资源监控

- 直读 `/proc` 采每个服务整棵进程树的常驻内存与 CPU, `ss` 按 socket 统计上下行流量
- 最近一小时的曲线在服务详情的资源页, 超阈值写告警事件
- 在线状态批量健康检查, `localhost`, `127.0.0.1`, `::1` 双栈自动探测 (Vite 只听 `[::1]` 也能识别)

### 通知

- **渠道**: 宿主桌面通知 (走桌面会话, 不依赖浏览器开着) + 通用 webhook (ntfy, Telegram 之类用 body 模板接)
- **路由规则**: 按事件类型和级别发往不同渠道; 崩溃重启, 熔断, 停用, 部署失败, 自启失败都会路由
- **免打扰时段**: 时段内不发, 可放行 error 级; 被限流丢掉的条数汇总成一行附在下一条里
- **通知中心**: 面板内未读数与已读游标, 每个渠道一键测试发送
- **定时提醒**: 比如每 40 分钟提醒喝水, 必须手动关闭, 音效, 内容, 图标可配

### 自启计划与开机报告

- 服务组和单个服务都能进自启计划, 逐项配顺序, 延时, 是否等就绪
- 每次开机生成一份报告, 逐项写 `started / skipped / failed / partial / not_ready / missing`; 端口已被占时, 健康检查通过记跳过 (不抢), 不通记失败
- 面板直接显示宿主层状态: Docker 是否 enabled, 容器 restart policy 对不对, 不对就给出修复脚本

### 低占用

- 面板一次轮询只拉一个聚合快照 `GET /api/snapshot`, 带 ETag, 没变化回 304 无体; 标签页隐藏时暂停轮询
- 看护巡检只做本地 PID 判定, 不发 HTTP; 停止态的服务只做低频探测且不计失败; 资源采样只采托管且在跑的服务
- 日志与事件按保留期清理; 实测数字见 [资源占用](#-资源占用)

### 深链接

- 每个视图都有自己的 URL: `/services/:name/{overview|logs|config|resources|events}`, `/monitor/ports`, `/notifications/rules`, `/autostart/boots` 等, 硬刷新, 前进后退, 发给别人都能直达
- 前端只用 [HX-UI](https://github.com/HengXin666/HX-UI) 组件

### 认证与反向代理

- 面板有自己的登录, 脚本用 `Authorization: Bearer <agentToken>`; 能访问端口不再等于能在宿主上执行命令
- 下游服务各有各的认证 (Bearer, Basic, 表单 Cookie), 由反代侧代填, 在面板登录一次即可

</details>

## 🧭 架构

<p align="center">
  <img src="docs/assets/flow.svg" width="100%" alt="数据流: 浏览器面板, Agent 脚本与开机编排进 hx-webx (注册表, 看护, 事件流), 再代理到本地服务, 发出通知, 在宿主上降权起进程">
</p>

1. **入口**: 浏览器面板 (React 19 + HX-UI) 和 Agent / 脚本都走 `/api`, 脚本用 `Authorization: Bearer <agentToken>`
2. **注册表**: 服务声明落盘 `data/registry.json`, 面板拉起过的进程落 `data/runtime.json`, 在线状态每 3 秒批量健康检查
3. **宿主执行**: 起停与重新部署经 `nsenter` 进宿主命名空间, `setpriv` 降权到宿主用户; 看护, 资源与流量采样直读 `/proc` 和 `ss`
4. **事件与通知**: 启动, 停止, 崩溃, 熔断, 部署, 开机报告都写进事件流, 再按路由规则发往桌面通知或 webhook
5. **按名字访问**: `/proxy/<name>/*` 反代到注册的主机和端口, 下游认证由反代侧代填
6. **开机**: systemd 拉起 Docker, 容器 `restart: unless-stopped` 自动起来, 面板就绪后按自启计划编排

<details>
<summary>原来的 ASCII 架构图</summary>

```
浏览器 ──> 面板 (React + HX-UI) ──> /api ─┐
AI / 脚本 ──────── Bearer token ──> /api ─┤
                                          ├─ 注册表 / 服务组 / 运行态   data/*.json
                                          ├─ 起停 / 重新部署: nsenter 进宿主命名空间 + setpriv 降权
                                          ├─ 看护 / 健康检查 / 资源与流量采样
                                          ├─ 事件流 + 通知路由 (桌面, webhook)
                                          ├─ 自启计划 + 开机报告
                                          └─ /proxy/<name>/* 反代 + 凭据代填 ──> 本地服务
```

</details>

| 路径                     | 作用                                                                      |
| ------------------------ | ------------------------------------------------------------------------- |
| `server/`                | Node + Express + TypeScript 服务端                                        |
| `web/`                   | React 19 + Vite + HX-UI 面板                                              |
| `docs/AI-INTEGRATION.md` | 给 AI 与脚本的接入手册: 接口速查, 端口避让, 起停语义, 可直接复制的 `curl` |
| `.agents/notes/`         | 决策记录: 每个设计为什么是这个形状, 放弃了什么                            |

开发命令和协作约定见 [AGENTS.md](AGENTS.md)

## 🚀 快速开始

HX-Webx 要管宿主上的进程, 所以容器必须用宿主网络和宿主 PID 命名空间运行 (`network_mode: host`, `pid: host`, `privileged`), compose 里已经写好

```bash
git clone https://github.com/HengXin666/HX-webx.git && cd HX-webx
scripts/redeploy.sh --foreground  # 拉 CI 为当前提交构建的镜像 ghcr.io/hengxin666/hx-webx:<sha> 并切换
scripts/install-guard.sh         # 宿主守护: 面板停了, 没了, 卡死都会被拉回
```

- 打开 <http://localhost:36000>
- 首次启动会生成管理员口令, 打印在 `docker logs hx-webx` 里, 同时写进数据卷的 `INITIAL-PASSWORD.txt` (读完删掉)
- 脚本用的 agent token 写到宿主 `~/.hxwebx/agent-token`
- 镜像只在 CI 构建 (`.github/workflows/gates.yml` 的 image 作业); 本地 `docker compose build` 只用于开发, 前端依赖 HX-UI 的本地副本, 先把 `docker-compose.yml` 里 `additional_contexts.hxui` 指向你的 HX-UI 目录
- 打开 `设置 → AI 接入`, 把提示词复制给你的 Agent

不用 Docker 也能直接跑 (Node >= 20), 默认端口 3000:

```bash
npm run setup && npm run build && npm start
```

开发模式: `npm run dev:server` + `npm run dev:web` (Vite 把 `/api` 与 `/proxy` 代理到 3000)

### 升级与守护

- **升级**: `git pull` 后跑 `scripts/redeploy.sh [提交]`, 不要用 `docker compose up -d --build`。它拉 CI 为该提交 (默认当前 HEAD, 须已在 main 上且 CI 跑完) 发布的 `ghcr.io/hengxin666/hx-webx:<sha>`, 核对镜像的 revision 标签, 再切换并等 `/healthz`; 没发布就什么都不动; 起不来就回滚到上一个健康镜像, `hx-webx:latest` 只指向过了健康检查的镜像。默认在独立的 `systemd --user` 单元里跑 (从面板里触发也不会被中断), 日志在 `~/.local/state/hx-webx/redeploy.log`; `--foreground` 在当前终端跑
- **守护**: `scripts/install-guard.sh` 装一个每 30s 跑一次的用户级定时器, 容器不存在, 已停止, 只创建未启动时立即拉回, `/healthz` 连续 3 次失败才重启 (5 分钟内最多一次); 记录在 `~/.local/state/hx-webx/guard.log`。没开 linger 时只在登录期间生效, 脚本会提示
- **暂停守护**: 要手动停面板维护时先 `touch ~/.local/state/hx-webx/guard.disabled`, 删掉即恢复; 卸载用 `scripts/install-guard.sh --uninstall`
- **核对**: `/api/info` 的 `build.commit` 是容器里镜像的提交, `cgroupTrapped` 列出没能脱离面板 cgroup, 会随面板一起停的服务

决策见 [.agents/notes/implemented/feature/2026-12-31-host-guard-and-safe-redeploy.md](.agents/notes/implemented/feature/2026-12-31-host-guard-and-safe-redeploy.md)

## ⏰ 开机自启动

开机链路有两层, 缺一层就不会发生:

```
机器开机
 └─ systemd 拉起 Docker              (docker 服务需要 enabled)
     └─ 容器 hx-webx 自动启动         (restart: unless-stopped; 被停或没起来由 hx-webx-guard.timer 拉回)
         └─ 面板就绪后按自启计划编排  (不挡面板可用, 开机有宽限期)
             └─ 逐项拉起, 写一份开机报告
```

宿主层没就绪时, 在宿主上跑 `scripts/install-autostart.sh` (幂等, 不会重启容器)

从下往上排查:

```bash
systemctl is-enabled docker                                       # 应为 enabled
docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' hx-webx    # 应为 unless-stopped
curl -s 'localhost:36000/api/autostart/boots?limit=1' -H "Authorization: Bearer $(cat ~/.hxwebx/agent-token)"
```

面板的自启动视图里能看到计划, 每次开机的报告, 宿主层状态, 还能 "现在跑一轮" 验证配置, 不用重启容器

## 📊 资源占用

<p align="center">
  <img src="docs/assets/metrics.svg" width="100%" alt="实测指标: 注册 42 个服务没有一个占 3000 / 5173 / 8080, 面板常驻内存约 133 MB, CPU 约 0.6%, ss -tinp 采样一次约 29 ms">
</p>

面板自身 (`node server/dist/index.js` 单个进程, 不含它拉起的服务) 实测, 注册 42 个服务, 12 个在线, 面板启动约 5 分钟后:

| 指标                     | 数值      | 怎么量的                                         |
| ------------------------ | --------- | ------------------------------------------------ |
| 常驻内存 (RSS)           | 约 133 MB | 宿主 `/proc/<pid>/status` 的 `VmRSS`             |
| CPU                      | 约 0.6%   | 90 秒内 `/proc/<pid>/stat` 的 utime + stime 增量 |
| 流量采样 `ss -tinp` 单次 | 约 29 ms  | 宿主上连跑 10 次取中位数                         |

面板拉起的服务各自在宿主的 `hxwebx-<名字>-*.scope` 里, 不在容器 cgroup 里, 所以 `docker stats hx-webx` 基本就是面板自己; `/api/info` 的 `cgroupTrapped` 里列出的服务除外

可以用 `HX_WEBX_RESOURCES=false`, `HX_WEBX_WATCHDOG=false` 关掉不需要的部分

## 🔧 配置

| 变量                                    | 默认                           | 说明                                          |
| --------------------------------------- | ------------------------------ | --------------------------------------------- |
| `PORT`                                  | `3000` (compose 里 `36000`)    | 监听端口                                      |
| `OPEN_BROWSER`                          | `true`                         | 启动时打开浏览器, 容器里设 `false`            |
| `KILL_ENABLED`                          | `true`                         | `false` 禁用终止 / 杀死接口                   |
| `HX_WEBX_DATA_DIR`                      | `<项目根>/data`                | 注册表, 运行态, 日志, 事件的目录              |
| `HX_WEBX_HOST_UID` / `HX_WEBX_HOST_GID` | `1000`                         | 面板启动服务时降权到的宿主用户                |
| `HX_WEBX_HOST_HOME`                     | 宿主用户的家目录               | 注入给子进程的 `HOME`, `setpriv` 不会自动改它 |
| `HX_WEBX_HOST_PID`                      | `1`                            | 宿主 init 的 PID, `pid: host` 下恒为 1        |
| `HX_WEBX_AUTH`                          | `on`                           | `off` 关闭门禁, 只用于排障, 启动时会显著告警  |
| `HX_WEBX_AUTH_USER`                     | `admin`                        | 管理员用户名                                  |
| `HX_WEBX_AUTH_PASSWORD`                 | 随机生成                       | 显式指定管理员口令                            |
| `HX_WEBX_HOST_TOKEN_PATH`               | `~/.hxwebx/agent-token` (宿主) | agent token 写到哪里                          |
| `HX_WEBX_AUTOSTART`                     | `true`                         | `false` 完全关掉自启编排                      |
| `HX_WEBX_AUTOSTART_SELF`                | `0`                            | 是否允许把面板自己当成可自启的服务            |
| `HX_WEBX_SELF_SERVICE`                  | 空                             | 显式指定哪个注册名是面板自己                  |
| `HX_WEBX_WATCHDOG`                      | `true`                         | `false` 关闭崩溃看护                          |
| `HX_WEBX_RESOURCES`                     | `true`                         | `false` 关闭资源监控                          |

## 🚧 已知限制

- 端口不自动分配也不预留: 面板只回答 "这个端口此刻空不空", 选哪个高位端口由 Agent 自己定; 两个 Agent 恰好同时查同一个端口仍可能撞上, 各自选不同的高位区间就能避开
- 面板内置的接入提示词只要求 "端口被占就换", 没写 "避开默认端口"; 想让 Agent 一开始就用高位端口, 在提示词后补一句
- 面板拉起的服务经 `systemd-run --user --scope` 脱离容器 cgroup, 面板重启不带走它们; 宿主没有 user bus (没登录且没开 `loginctl enable-linger`) 时只能原地运行, 会随面板一起停, 这时事件流有 `service.cgroup_trapped` 警告, `/api/info` 的 `cgroupTrapped` 列出它们
- 崩溃看护只接管面板启动过的服务; 终端里手起再注册进来的服务, 崩了不会被拉起

## 📈 项目进展

<p align="center">
  <img src="https://raw.githubusercontent.com/HengXin666/HX-webx/readme-stats/stats.svg" width="100%" alt="HX-Webx 进展: 提交数, 合入的 PR, 净增代码行与活跃天数, 净代码行折线与每周提交柱">
</p>

<sub>这张卡由 <code>.github/workflows/readme-stats.yml</code> 从 git 历史重画, 推到 <code>readme-stats</code> 分支; main 有推送时和每周一更新</sub>

## 🎯 路线图

- [x] 服务端快照, 通知渠道, 自启计划, 部署字段与低占用 (#6)
- [x] 面板接入 HX-UI, 每个视图都有 URL, 单一轮询 store (#7, #11)
- [x] 崩溃看护与自启只由一处负责拉起, pinned 取代 autostart (#16)
- [x] 定时提醒可交给灵动岛显示, `/fired` 回写 (#20)
- [ ] 关键服务的平滑发版: 计划操作锁, 端口预检, 灰度与回滚 (#17, PR #18)
- [ ] 服务活跃度统计, 闲置关停与提醒 (#14)
- [ ] 从接入开始简化人机与 Agent 交互, 清理多余语义 (#13)

## 🤝 参与贡献

- 先开 issue 说清要改什么, 再从 `main` 拉分支
- 提交前跑 `npm run typecheck`, 服务端单测 (`npm --prefix server run build` 后 `npm run test:*`, 列表见 `.github/workflows/gates.yml`) 和 `npm run verify-notes`
- 改了行为, 架构, 共享契约或工具链, 同一个提交里加或更新一篇 Agent Note (`.agents/notes/`), 规则见 [AGENTS.md](AGENTS.md)
- PR 正文写 `## Why` 和 `Closes #N`, CI 绿后 squash 合入
- README 的卡片 (`docs/assets/*.svg`) 是生成的, 不手改: 改 `docs/assets/showcase.json`, 再用 HX-Home 的 `hx-readme-showcase` skill 生成

## 📄 许可

[MIT](LICENSE) © 2026 HengXin666

<p align="center">
  <img src="docs/assets/art/sticker.png" width="96" alt="看板娘抱着一大杯水, 喝水提醒响了">
  <br>
  <sub>看板娘守着每个服务的心跳, 也记得按时提醒你喝水</sub>
</p>
