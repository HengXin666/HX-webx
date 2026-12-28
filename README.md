<p align="center">
  <img src="docs/assets/readme/banner.svg" width="100%" alt="HX-Webx: 单机本地服务部署监控平台">
</p>

<p align="center">
  <a href="https://github.com/HengXin666/HX-webx/actions/workflows/gates.yml"><img src="https://github.com/HengXin666/HX-webx/actions/workflows/gates.yml/badge.svg" alt="gates"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/HengXin666/HX-webx?style=flat-square" alt="License"></a>
  <img src="https://img.shields.io/badge/Node-%E2%89%A520-3fb950?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node >= 20">
  <img src="https://img.shields.io/badge/React-19-58c4ff?style=flat-square&logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.7">
  <img src="https://img.shields.io/badge/UI-HX--UI-ff88ff?style=flat-square" alt="HX-UI">
  <img src="https://img.shields.io/badge/Docker-Compose-bc8cff?style=flat-square&logo=docker&logoColor=white" alt="Docker Compose">
</p>

<p align="center">
  <b>本地开发并行跑十几个项目, 各占各的高位端口, 不用记端口</b><br>
  <sub>Agent 一行 <code>webx run</code> 起服务, 端口由面板分配; 你用名字找到它, 起停, 看护, 监控都在同一个面板里</sub>
</p>

<p align="center">
  <a href="#为什么要它">为什么要它</a> ·
  <a href="#给-agent-的三条命令">Agent 接入</a> ·
  <a href="#截图">截图</a> ·
  <a href="#亮点">亮点</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#开机与常驻">开机与常驻</a> ·
  <a href="#资源占用">资源占用</a> ·
  <a href="#配置">配置</a> ·
  <a href="#架构">架构</a>
</p>

---

## 为什么要它

每个 Agent 起服务都用同一组默认端口: 3000, 5173, 8080; 两个项目一起开发, 第二个就 `EADDRINUSE`; 换个端口能起来, 过两天谁也记不住 `28317` 是哪个项目

HX-Webx 管的就是这件事:

- **端口异化**: Agent 不挑端口, 也不用 3000 / 5173 / 8080 这类默认端口; 面板从 20000-39999 里给每个服务分配一个专属端口, 同名服务永远拿回同一个
- **名字代替端口**: 服务叫 `blog-web`, 之后 `/proxy/blog-web/` 直达; 地址簿把每个在监听的端口对到一个名字, 落在默认端口上的标成 "该异化"
- **Agent 只需要知道面板在**: 一条 `webx run <名字> -- <命令>`, 注册, 分配端口, 启动, 等就绪一次做完; 不用读 token, 不用查端口, 不用配组
- **按项目自动分组**: 同一个 git 仓库下的服务自动归为一个项目, 前端 + 后端不用再手动编组
- **面板起的进程有人看护**: 崩溃自动拉起, 连崩熔断; 标成 "常驻" 的服务开机就起, 崩了一直重试

作者这台机器上注册了 42 个服务, 没有一个占着 3000, 5173 或 8080

## 给 Agent 的三条命令

`scripts/install-autostart.sh` 把 `webx` 装到 `~/.local/bin`; 面板把自己的地址写到 `~/.hxwebx/url`, token 写到 `~/.hxwebx/agent-token`, CLI 自己读

```bash
webx run blog-web -- npm run dev -- --port $PORT --host 127.0.0.1   # 在当前目录注册并启动, 端口由面板分配
webx ls                                                             # 名字, 端口, 状态, 项目
webx stop blog-web        # 先 SIGTERM, 超时 SIGKILL        webx rm blog-web   # 停止并注销
```

返回里有直连 `url`, 代理地址, 日志地址和 `project`; 同名再 `run` 一次: 命令没变且在跑就直接返回, 变了就按原端口重启。起不来时返回日志尾巴, 多半是命令没用 `$PORT`

背后的机制:

| 说法                | 实际做的事                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 端口分配            | `POST /api/run` 跳过已登记和正在监听的端口, 从 `HX_WEBX_PORT_RANGE` (默认 20000-39999) 挑第一个空闲的; 注入 `PORT`, 命令里的 `{port}` 也替换 |
| 名字是身份          | 同名服务沿用原端口; `/proxy/<name>/...` 反代到它, 支持 WebSocket; `GET /api/ports` 是地址簿                                                  |
| 就绪判定            | 对 `/` (或 `healthPath`) 收到任何 500 以下的回应就算在线, 不用为了探活凑一个静态路径                                                         |
| 项目                | `cwd` 的 git 根目录名就是项目, 可以手动覆盖; 服务列表按项目分组                                                                              |
| 让 Agent 知道这一切 | 面板 `设置 → AI 接入` 一键复制提示词; 30 行的契约在 [docs/AI-INTEGRATION.md](docs/AI-INTEGRATION.md); 没有 CLI 时直接 `POST /api/run`         |

## 截图

真实运行中的面板, 这台机器上注册了 42 个服务 (截图来自上一版界面, 侧边栏收成 服务 / 地址簿 / 事件 / 设置 四项后待更新)

<table>
  <tr>
    <td width="50%"><img src="docs/assets/readme/screens/services-light.webp" alt="服务列表: 按状态筛选, 每张卡一个主操作"></td>
    <td width="50%"><img src="docs/assets/readme/screens/services_hark2api_overview-dark.webp" alt="服务详情: 访问地址, 部署信息, 状态"></td>
  </tr>
  <tr>
    <td align="center">服务</td>
    <td align="center">服务详情 <code>/services/:name/overview</code></td>
  </tr>
</table>

## 亮点

### 一键起停与重新部署

- **托管起停**: 在项目路径下执行启动命令, 以端口应答为就绪判据; 每个服务只有两个动作: `停止` (先 SIGTERM, 宽限期后 SIGKILL; 外部服务按端口停) 和 `移除` (停止 + 注销)
- **新建只要 3 个字段**: 名字, 启动命令, 项目路径; 端口自动分配, 其余 (环境变量, `preStart`, 超时, 健康检查路径) 收在 "高级" 里
- **一键重新部署**: 可选 `git pull --ff-only`, 跑 `preStart`, 再重启; 构建在停止之前, 构建失败时旧实例继续服务; 每一步的结果都记进事件流
- **外部服务**: 别人起的端口在地址簿里点 "登记为外部服务", 起个名字, 面板只做书签, 代理和在线状态

### 崩溃看护

- 面板托管的服务异常退出后自动重启; 60 秒内连崩 3 次熔断冷却, 反复熔断自动停用看护并告警
- 用户点过 "停止" 的服务永不回拉; 常驻服务永不放弃
- 启动, 停止, 崩溃, 熔断, 部署, 通知结果逐条落盘成事件流, 按天, 级别, 服务回看

### 逐服务资源监控

- 直读 `/proc` 采每个服务整棵进程树的常驻内存与 CPU, `ss` 按 socket 统计上下行流量
- 最近一小时的曲线在服务详情的资源页, 超阈值写告警事件
- 在线状态批量健康检查, `localhost`, `127.0.0.1`, `::1` 双栈自动探测 (Vite 只听 `[::1]` 也能识别)

### 通知

- **渠道**: 宿主桌面通知 (走桌面会话, 不依赖浏览器开着) + 通用 webhook (ntfy, Telegram 之类用 body 模板接); 每个启用的渠道都收警告与错误
- **通知中心** (`/events/inbox`): 要你动手的事, 加上未读的警告与错误; 被限流丢掉的条数汇总成一行附在下一条里

### 常驻与开机

- 一个开关: 常驻的服务在面板启动时由看护统一拉起, 崩溃后无限退避重试; 不常驻的照常熔断
- 进程经 `systemd-run --user --scope` 移出容器 cgroup, 重建面板容器不再带走正在开发的服务, 新面板起来直接接管还活着的 PID
- 每次开机写 `boot.started` 和 `boot.finished` 两条事件, 在事件页按 "开机" 类别回看

### 低占用

- 面板一次轮询只拉一个聚合快照 `GET /api/snapshot`, 带 ETag, 没变化回 304 无体; 标签页隐藏时暂停轮询
- 看护巡检只做本地 PID 判定, 不发 HTTP; 停止态的服务只做低频探测且不计失败; 资源采样只采托管且在跑的服务
- 日志与事件按保留期清理; 实测数字见 [资源占用](#资源占用)

### 深链接

- 四个页面, 每个视图都有自己的 URL: `/services/:name/{overview|logs|config|resources|events}`, `/ports?q=8080`, `/events/inbox`, `/settings/notifications` 等, 硬刷新, 前进后退, 发给别人都能直达; 旧地址自动跳到新位置
- 前端只用 [HX-UI](https://github.com/HengXin666/HX-UI) 组件

### 认证与反向代理

- 面板有自己的登录, 脚本用 `Authorization: Bearer <agentToken>`; 能访问端口不再等于能在宿主上执行命令
- 下游服务各有各的认证 (Bearer, Basic, 表单 Cookie), 由反代侧代填, 在面板登录一次即可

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
- 打开 `设置 → AI 接入`, 把提示词复制给你的 Agent

不用 Docker 也能直接跑 (Node >= 20), 默认端口 3000:

```bash
npm run setup && npm run build && npm start
```

开发模式: `npm run dev:server` + `npm run dev:web` (Vite 把 `/api` 与 `/proxy` 代理到 3000)

## 开机与常驻

开机链路有两层, 缺一层就不会发生:

```
机器开机
 └─ systemd 拉起 Docker              (docker 服务需要 enabled)
     └─ 容器 hx-webx 自动启动         (restart: unless-stopped)
         └─ 面板就绪后看护拉起所有常驻服务 (有几秒宽限期, 还活着的直接接管)
```

宿主层没就绪时, 在宿主上跑 `scripts/install-autostart.sh` (幂等, 不会重启容器; 顺带安装 `webx` CLI)

```bash
systemctl is-enabled docker                                       # 应为 enabled
docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' hx-webx    # 应为 unless-stopped
```

想让某个服务开机就起: 服务卡片上打开 "常驻", 或 `webx run <名字> --pin -- ...`

## 资源占用

面板自身 (`node server/dist/index.js` 单个进程, 不含它拉起的服务) 实测, 注册 42 个服务, 12 个在线, 面板启动约 5 分钟后:

| 指标                     | 数值      | 怎么量的                                         |
| ------------------------ | --------- | ------------------------------------------------ |
| 常驻内存 (RSS)           | 约 133 MB | 宿主 `/proc/<pid>/status` 的 `VmRSS`             |
| CPU                      | 约 0.6%   | 90 秒内 `/proc/<pid>/stat` 的 utime + stime 增量 |
| 流量采样 `ss -tinp` 单次 | 约 29 ms  | 宿主上连跑 10 次取中位数                         |

`docker stats hx-webx` 看到的是整个容器 cgroup, 面板拉起的服务都算在里面, 不是面板自己的占用

可以用 `HX_WEBX_RESOURCES=false`, `HX_WEBX_WATCHDOG=false` 关掉不需要的部分

## 配置

| 变量                                    | 默认                           | 说明                                          |
| --------------------------------------- | ------------------------------ | --------------------------------------------- |
| `PORT`                                  | `3000` (compose 里 `36000`)    | 监听端口                                      |
| `OPEN_BROWSER`                          | `true`                         | 启动时打开浏览器, 容器里设 `false`            |
| `KILL_ENABLED`                          | `true`                         | `false` 禁用启动 / 停止接口                   |
| `HX_WEBX_DATA_DIR`                      | `<项目根>/data`                | 注册表, 运行态, 日志, 事件的目录              |
| `HX_WEBX_HOST_UID` / `HX_WEBX_HOST_GID` | `1000`                         | 面板启动服务时降权到的宿主用户                |
| `HX_WEBX_HOST_HOME`                     | 宿主用户的家目录               | 注入给子进程的 `HOME`, `setpriv` 不会自动改它 |
| `HX_WEBX_HOST_PID`                      | `1`                            | 宿主 init 的 PID, `pid: host` 下恒为 1        |
| `HX_WEBX_AUTH`                          | `on`                           | `off` 关闭门禁, 只用于排障, 启动时会显著告警  |
| `HX_WEBX_AUTH_USER`                     | `admin`                        | 管理员用户名                                  |
| `HX_WEBX_AUTH_PASSWORD`                 | 随机生成                       | 显式指定管理员口令                            |
| `HX_WEBX_HOST_TOKEN_PATH`               | `~/.hxwebx/agent-token` (宿主) | agent token 写到哪里                          |
| `HX_WEBX_PORT_RANGE`                    | `20000-39999`                  | 新服务的端口分配段                            |
| `HX_WEBX_AUTOSTART`                     | `true`                         | `false` 开机时不拉起常驻服务                  |
| `HX_WEBX_ESCAPE_CGROUP`                 | `1`                            | `0` 让托管进程留在容器 cgroup 里              |
| `HX_WEBX_WRITE_URL`                     | `1`                            | `0` 不把面板地址写到 `~/.hxwebx/url`          |
| `HX_WEBX_WATCHDOG`                      | `true`                         | `false` 关闭崩溃看护                          |
| `HX_WEBX_RESOURCES`                     | `true`                         | `false` 关闭资源监控                          |

## 架构

```
浏览器 ──> 面板 (React + HX-UI) ──> /api ─┐
webx CLI / 脚本 ── Bearer token ──> /api ─┤
                                          ├─ 注册表 / 运行态 / 端口分配   data/*.json
                                          ├─ 起停 / 重新部署: nsenter 进宿主命名空间 + setpriv 降权
                                          ├─ 看护 / 健康检查 / 资源与流量采样
                                          ├─ 事件流 + 通知 (桌面, webhook)
                                          ├─ 常驻服务开机拉起
                                          └─ /proxy/<name>/* 反代 + 凭据代填 ──> 本地服务
```

| 路径                     | 作用                                                                      |
| ------------------------ | ------------------------------------------------------------------------- |
| `server/`                | Node + Express + TypeScript 服务端                                        |
| `web/`                   | React 19 + Vite + HX-UI 面板                                              |
| `docs/AI-INTEGRATION.md` | 给 Agent 的接入说明: 端口异化, 三条命令, HTTP 速查                       |
| `scripts/webx`           | Agent 用的 CLI, bash + curl 的薄壳                                        |
| `.agents/notes/`         | 决策记录: 每个设计为什么是这个形状, 放弃了什么                            |

开发命令和协作约定见 [AGENTS.md](AGENTS.md)

## 已知限制

- 端口只对新服务自动分配: 已有的 42 个服务保持原端口不动, 地址簿把其中落在默认端口上的标成 "该异化", 要换由你决定
- 显式传 `--port` 仍然允许 (对接必须固定端口的外部回调), 落在默认端口上只给提醒不拒绝
- 移出容器 cgroup 依赖宿主用户的 systemd (`loginctl enable-linger`); 没有时退回容器 cgroup, `docker restart` 会带走托管进程, 由常驻拉起
- 崩溃看护只接管面板启动过的服务; 登记的外部服务崩了不会被拉起
- 健康检查只看 HTTP 能不能应答; 不说 HTTP 的服务 (纯 TCP, gRPC) 会一直显示离线
