# HX-Webx · 本地服务发现与注册中心

> 把散落在你机器上的本地服务统一管起来：**AI / 脚本 / 你自己**都可以把服务端口注册进来，
> 浏览器里一眼看到谁在线、一键**启动 / 停止**、打开/代理访问、看日志、
> 一键**终止**甚至**强制杀死**。再也不用记「那个服务跑在哪个端口」了。
>
> 更进一步：把「一个项目的前端 + 后端」编成**服务组**，一键**整组启动 / 关闭**（按顺序起、
> 反序停），并让它们在**开机后自动跟着面板一起起来**。

---

## 它解决什么问题

| 场景 | 以前 | 有了 HX-Webx |
| --- | --- | --- |
| AI 帮你起了个服务 | 不知道起了没、在哪个端口 | AI 注册后你直接在面板看到，还能复制代理地址 |
| 端口冲突 | 起服务报 EADDRINUSE，慢慢排查 | 先查 `GET /api/ports/:port`，占用方一目了然 |
| 服务太多记不住 | 到处翻终端/日志找端口 | 注册中心统一发现，带在线状态 |
| 想停掉一个服务 | 手动找 PID 去 kill | 面板一键「停止」（面板启的）/「终止」/「杀死」 |
| 改完代码要重启服务 | 切回终端、翻历史命令 | 注册项带 `startCommand` 就能在卡片上点「启动」 |
| 前端后端要一起起、一起停 | 逐个点两次按钮，还要自己记住谁先谁后 | **服务组**：一键整组启动（按序）/ 关闭（反序） |
| 重启机器后一堆服务都没了 | 挨个 cd 到项目目录手工起 | **服务组自启动**：面板起来后自动把该起的按组拉起来 |
| 服务跑起来报错看不到 | 日志散在各自的终端里 | 面板「日志」直接看 stdout/stderr 尾部 |
| 服务端口是临时随机分配的 | 无从得知 | 服务端 `0.0.0.0:0` 拿到端口后注册到中心即可 |

## 核心能力

- **注册中心**：`POST /api/services` 注册/更新服务（名称、主机、端口、协议、路径、健康检查路径、TTL 等）
- **项目路径与启动命令**（2026-09-13 新增）：注册时可选带 `workdir`（项目根绝对路径）与
  `startCommand`（在 workdir 下执行的启动命令）。卡片上会显示这两项，并提供
  **「VSCode」一键打开目录**、「复制路径」、「复制启动命令」、「复制完整命令」（`cd <dir> && <cmd>`）。
  这样面板既是"服务发现"，也是"我该去哪里改、怎么重新起来"的答案。
- **面板启动 / 停止 / 日志**（2026-09-14 新增）：配了 `startCommand` + `workdir` 的服务，
  卡片上直接 **「启动」**，不用切终端；运行中显示 PID 与已运行时长，**「停止」**优雅终止
  （整进程组，绝不留下孤儿），**「日志」**看 stdout/stderr 尾部（自动刷新）。
  - 启动是"真启动"：进程必须在 8 秒内把端口探通才算成功；
    命令自己退出、端口被占、没配命令，都会明确报错并把日志尾巴带回来。
  - **停止只作用于面板自己启动的进程组**。你在终端手工起的服务，面板不会去碰 ——
    要按端口清理请用「终止 / 杀死」。
  - 前端代理、健康检查、kill 全部照旧，注册项格式向后兼容（老条目只是没有托管运行态）。
- **五个 Tab · 各回答一个问题**（2026-09-15 新增；2026-10-04 加总览与运维）：
  **总览**（整体总况 + 待办清单 —— **默认页**）· **分组视图**（一个项目的前端后端放一起，整组一键启停）·
  **全部服务**（平铺管单个进程：代理访问 / 日志 / 终止）· **自启动**（配置哪些服务组开机自启）·
  **运维**（事件流 / 崩溃看护 / 桌面通知通道）。Tab 上带计数徽章，「有几件事」不用点进去就能看见。
- **总览 · 打开面板第一眼就知道该动什么**（2026-10-04 新增）：
  - **一句话结论**（「9 个服务需要处理」/「一切正常」）+ **互斥且穷尽的健康分层**
    （运行中 / 正在自愈 / 已退出 / 已停止 / 未托管，五个数相加 = 注册总数）。
  - **待办清单只列"看护救不了"的事**：看护已停用、熔断冷却中、看护永远不会追认的旧记录、
    看护关着却已退出、手起且离线的服务、端口冲突、执行通道不可用……
    **用户主动停掉的服务、以及看护正在自愈的服务都不列** —— 本机常年只有 5~6 个服务在线，
    把"离线"一股脑列出来会让清单永远有十条，然后被整份无视。
  - **同类问题合并成一条**（8 个服务同一原因 = 1 行，名字并排在详情里）——
    实测第一版逐条列出来就是 8 行一模一样的文案，清单共 15 条，扫一眼就知道"大部分是废话"。
  - 每行都能**点进去处理**（切 Tab 并定位到该服务/该组），不做"点了没反应"的行。
  - 「配了启动命令但从未被面板启动过」是**机会**不是**问题**，单独提示在清单外。
- **运维三件套 · 事件日志 / 桌面通知 / 崩溃自愈**（2026-10-04 新增）：面板不只是"看得见服务"，
  而是**在没人看着的时候也能管事**。
  - **崩溃自愈看护**：服务异常退出后**自动重启**。判据写死在服务端（不是可配项）：
    巡检每 5s（纯本地 PID 判定，不做 HTTP 探活，几十个服务也不顶穿周期）·
    **60s 窗口内连崩 3 次则熔断**，暂停自动重启 30s（冷却后允许一次**干净**重试）·
    60s 内接连熔断 2 次则**自动停用看护并落盘警告**，等人工介入。
  - **边界没有放宽**：只接管**面板启动过**的服务（手起的永不接管，与「停止只停自己拉起的」同一条边界）·
    用户点过「停止」的服务**永不回拉**（`stopRequested` 直接放行）· 手动「启动」会**清零崩溃计数**
    （按了启动就是在说"再试一次"，留着旧账会让第一次崩溃就熔断）· 守护化的服务不进看护（没有可查的 PID）。
  - **桌面通知**：崩溃 / 熔断 / 自动停用时**直接弹系统通知**（走宿主桌面会话的 DBus，
    不是浏览器 `Notification` —— 服务半夜崩掉时没人开着面板，浏览器通知发不出去）。
    通道不可用时面板顶部挂红条并给出原因，**且不影响自愈**：失败原因如实写进事件流。
  - **事件日志**：编排层动作（启动 / 停止 / 崩溃重启 / 熔断 / 停用 / 通知结果 / 自启编排）
    逐条落盘 `data/ops/events-YYYY-MM-DD.jsonl`，每条都带服务端时间戳。
    与 `data/logs/<name>.log` **刻意分开且互不复制**：日志是服务的 stdout（常常没有时间戳），
    事件流回答的是「它是什么时候没的」。面板可按级别 / 服务 / **按天**翻历史。
  - 接口见 `docs/AI-INTEGRATION.md` §2.12；开关是 `HX_WEBX_WATCHDOG=false`（整个实例关闭看护）。
- **服务组 · 一键整组启停**（2026-09-15 新增）：把一个项目的多个服务编成一组
  （典型：前端 dev server + 后端 API），在组卡片上 **「▶ 一键启动」/「■ 一键关闭」**。
  - **启动按组内顺序串行**，每个成员都等端口就绪再起下一个 —— 顺序正是组存在的理由，
    所以并发会把组降级成一个批量按钮（见决策记录）。
  - **停止按启动顺序反序**（先停前端，再停后端）。失败与跳过都不中断后续成员：
    一组里挂掉一个时，你要看的是「其余几个起来了、哪一个为什么没起来」，而不是整组卡住。
  - **不分是否面板托管**：成员是你在终端起的，组停止会如实记成「跳过」而不是失败 ——
    「只停自己拉起的进程」这条边界没有因为组而放宽。
  - 组不记录运行态：**「这组跑没跑」永远是从成员的实时状态聚合出来的**，不可能失配。
    老注册表格式不受影响，不建组时面板行为与之前完全一致。
- **服务组自启动 · 开机自动拉起**（2026-09-15 新增）：在组编辑里勾上「开机自启」，
  面板（容器）被系统拉起之后，会按顺序把这一组服务一并带起来。默认 **关闭**。
  - 开机链路的**两层**必须分清（面板的「自启」按钮里也是这么显示的）：
    ① **HX-Webx 自己**由 Docker 负责 —— compose 的 `restart: unless-stopped` +
    宿主 Docker 服务开机自启；② **服务组**由服务端负责 —— 起来之后读 `data/groups.json` 编排。
    ①不需要本项目写代码，但缺了它 ② 永远不会发生（`GET /api/info` 会如实报 `autostartMode`）。
  - **不抢开机**：Docker 通常比宿主自己的 systemd/桌面自启先就绪，所以 boot 触发有 12 秒宽限期，
    等不到就延后重试，避免跟用户自己的开机流程抢端口。
  - **不覆盖手起的服务**：端口上已经有进程的成员记成「跳过」，自启只负责「没人跑的」。
  - **默认不把 HX-Webx 自己当成可自启的服务**（它是容器，由 restart policy 管），
    要改设 `HX_WEBX_AUTOSTART_SELF=1`。整体开关是 `HX_WEBX_AUTOSTART=false`。
  - **配置在「自启动」Tab 里**：每个服务组一行 + 一个开关，打开即时生效并落盘；
    同屏还能看到实现方式、会自启的组、以及**上一次编排每一条结果**，
    并点「现在跑一轮编排」验证配置，不必重启容器。
- **回环地址双栈探测**（2026-09-14 新增）：`localhost` / `127.0.0.1` / `::1` 三种写法等价，
  探测与代理会自动选通的那一栈（Vite 默认只监听 `[::1]`，写 `127.0.0.1` 也能正常识别）。
- **服务图标**（2026-09-14 新增）：卡片上显示每个服务自己的图标，**自动发现**
  （PWA manifest → `<link rel="icon">` → `/favicon.ico` → `og:image`），
  不需要注册方填任何东西；注册项带 `icon` 字段可覆盖。找不到就回退成「注册名首字母」的占位，
  不会出现破图。接口：`GET /api/services/:name/icon`。
- **服务发现**：`GET /api/services` 列出全部服务 + 实时在线状态（每 3 秒轮询健康检查）
- **前端代理**：`/proxy/<name>/...` 直接反向代理到目标服务，无需记住端口
- **端口查询**：`GET /api/ports/:port` 查询某端口被哪些注册服务/系统进程占用（AI 注册前避让）
- **编辑注册项**：`PUT /api/services/:name`（或面板卡片上的「编辑」）——
  改端口 / 启动命令 / 描述 / 健康路径等，**只改声明，不动进程**。
  注册名不可改（它是主键，也是日志文件名与服务组的引用键）。
- **终止 / 杀死**：`POST /api/services/:name/kill`
  - `SIGTERM`：优雅终止，进程收到信号自行收尾
  - `SIGKILL`：强制杀死进程
  - **两种信号都保留注册项**（卡片继续显示为「已停止」，可直接再点「启动」）。
    要从列表里去掉请用 `DELETE /api/services/:name` —— "杀进程"与"移除注册"是两个动作
    （2026-10-11 修正：此前 SIGKILL 会顺手摘掉注册项，用户点「杀死」看到元素消失，
    与"杀进程"的直觉不符）。
- **TTL 自动下线**：临时服务可带存活期限，到期自动从列表消失
- **数据持久化**：注册信息落盘 `data/registry.json`；面板托管运行态（含看护状态）落盘
  `data/runtime.json`；面板启动的服务日志落盘 `data/logs/<name>.log`（5MB 轮转）；
  运维事件落盘 `data/ops/events-<日期>.jsonl`（按天切分，追加写）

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
| `HX_WEBX_DATA_DIR` | `<项目根>/data` | 数据目录（注册表 + 运行态 + 日志） |
| `HX_WEBX_HOST_UID` | `1000` | 面板启动时降权到的**宿主用户 uid**（容器形态必配） |
| `HX_WEBX_HOST_GID` | `1000` | 同上，宿主 gid |
| `HX_WEBX_HOST_HOME` | `/home/hx` | 注入给子进程的 `HOME`（见下方说明） |
| `HX_WEBX_HOST_PID` | `1` | 宿主 PID 命名空间的 init 进程 PID（`pid: host` 下恒为 1） |
| `HX_WEBX_AUTOSTART` | `true` | 服务端启动后是否把标了自启的服务组一并拉起；`false` 完全关掉编排 |
| `HX_WEBX_AUTOSTART_SELF` | `0` | 是否允许把 HX-Webx 自己当成可自启的服务（默认否，见上文） |
| `HX_WEBX_SELF_SERVICE` | 空 | 显式指定「哪个注册名是面板自己」（workdir 判据不适用时用） |

## Docker 部署

> **关键：必须用 host 网络 + 宿主 PID 命名空间运行。** HX-Webx 的核心是管理宿主机上的
> 本地服务——发现端口、前端代理、启动/停止、终止/杀死 AI 起的进程。缺一不可：

- `network_mode: host` —— 共享宿主网络栈，才能探测宿主端口占用、代理直达宿主服务
- `pid: host` + `privileged` —— 容器内的 `kill`/`lsof` 才能作用到宿主进程，
  也是「面板启动」能 `nsenter -t 1` 进宿主命名空间的前提

### 面板「启动」是怎么落到宿主上的

容器里既没有 `uv`，也没有你的宿主用户和项目路径，所以启动**不是**在容器里 fork，
而是：

```
容器 → nsenter -t 1 -m -p -i -u -n → 宿主命名空间 → setpriv 降权到 hx → bash -lc "cd <workdir> && <startCommand>"
```

因此容器镜像需要 `nsenter`（Dockerfile 里已装 util-linux），宿主上需要 `setpriv`
（util-linux，绝大多数发行版自带）。两者缺一会让启动整体不可用，此时
`GET /api/info` 的 `execMode` 会显示 `unavailable` 并说明原因 —— 不会静默失败。

**`HOME` 为什么要单独配**：`setpriv` 只换 uid/gid，不会改 `HOME`；
不显式注入的话，子进程仍会去写容器的 `/root/.cache`，于是 `uv` / `npm` 全部因权限失败。

**注意**：面板启动的进程与容器同属一个 cgroup，`docker restart` 会把它们一起带走。
**这正是「服务组自启动」存在的原因之一**：重启机器/容器后，标了自启的组会被重新拉起，
所以你不需要把每一个服务都交给 systemd；但这也意味着**自启的服务活不过 `docker restart` 之外的
编排动作**，真正要长期独立存活的服务仍然应该自托管。

### 开机自启是怎么串起来的

```
机器开机
   └─ systemd 拉起 docker（要求 docker 服务本身 enabled）
        └─ 容器 hx-webx 因 restart: unless-stopped 自动启动
             └─ 服务端监听 36000 后，后台跑一轮服务组编排（不挡面板可用）
                  └─ 按 groups.json 里 autostart=true 的组，逐个等端口就绪地拉起成员
```

排查顺序（从下往上，哪一步断了就在哪一步修）：

```bash
systemctl is-enabled docker            # ① 应为 enabled（否则开机不启 Docker，后面全免谈）
docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' hx-webx   # ② 应为 unless-stopped
curl -s localhost:36000/api/info | grep autostartMode            # ③ 应为 container-restart-policy
curl -s localhost:36000/api/autostart                            # ④ 看 mode / enabled / 上次编排结果
```

面板右上角的 **「自启」** 按钮把 ③④ 两件事直接摆在页面上，还带一个「现在跑一轮编排」
按钮 —— 不必重启容器就能验证配置对不对。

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
│       ├── index.ts        # 入口：静态前端 + API + 代理 + 启动后自启编排
│       ├── registry.ts     # 注册中心【声明】（data/registry.json）
│       ├── groups.ts       # 服务组【编排声明】（data/groups.json，不持有运行态）
│       ├── autostart.ts    # 服务组自启动编排（data/autostart.json 记上次结果）
│       ├── favicon.ts      # 服务图标自动发现 + 缓存（派生数据）
│       ├── runtime.ts      # 运行态【派生】（data/runtime.json，重启对账）
│       ├── launcher.ts     # 宿主执行适配器（nsenter 降权 / 进程组终止 / 日志）
│       ├── serviceControl.ts # 单个服务的启动 / 停止 / 日志
│       ├── groupControl.ts # 服务组的批量启停（只调 serviceControl 的公开方法）
│       ├── health.ts       # 健康检查监控（在线状态）
│       ├── events.ts       # 运维事件流（data/ops/events-<日期>.jsonl）
│       ├── notify.ts       # 桌面通知通道（宿主会话探测 + 去重限流）
│       ├── supervisor.ts   # 看护判定：崩溃窗口 / 熔断 / 退避 / 自动停用
│       ├── watchdog.ts     # 看护循环与埋点（判定与动作在这里汇合）
│       ├── resources.ts    # 资源采样：/proc 直读内存与 CPU，环形历史 + 阈值告警
│       ├── traffic.ts      # 网络流量：ss -tin 按 socket 取收发字节，按进程树聚合
│       ├── processUtils.ts # 端口查进程 / kill / 健康检查 / 开浏览器
│       └── routes/
│           ├── api.ts      # /api 注册发现与生命周期接口
│           ├── groups.ts   # /api/groups 与 /api/autostart
│           ├── ops.ts      # /api/ops 事件流 / 看护 / 通知体检
│           ├── resources.ts # /api/ops/resources 当前值 / 曲线 / 手动采样 / 清空
│           └── proxy.ts    # /proxy 前端代理
├── web/                    # React + TypeScript + Vite 前端面板
│   └── src/
│       ├── App.tsx         # 主面板（布局 + 状态归属；动作全在 hooks 里）
│       ├── aiPrompt.ts     # 复制给 AI 的接入提示词（会随能力增长的契约文本）
│       ├── attention.ts    # 「需要处理」的**唯一**判据（总览清单 + Tab 徽章共用）
│       ├── components/     # 服务卡片 / 注册弹窗 / 端口查询 / 日志弹窗
│       │                   # + 服务组卡片 / 组编辑弹窗 / 自启动面板
│       │                   # + 总览页 / 运维面板 / 资源监控页 / 全部服务 Tab
│       ├── hooks/          # useServices / useServiceActions / useToast
│       └── index.css       # 入口（HX-UI 样式 + 图标登记）
├── docs/AI-INTEGRATION.md  # AI 接入文档
├── .agents/notes/          # 决策记录（改非平凡代码要同步更新）
└── data/                   # 运行数据（registry.json / runtime.json / logs/，gitignore）
```

## API 一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/services` | 服务列表（含在线状态） |
| GET | `/api/services/:name` | 单个服务详情 |
| POST | `/api/services` | 注册 / 更新服务 |
| DELETE | `/api/services/:name` | 注销（不杀进程） |
| POST | `/api/services/:name/start` | **启动**（在 workdir 下执行 startCommand） |
| POST | `/api/services/:name/stop` | **停止**（只停面板启动的进程组，`signal` 可选 SIGKILL） |
| GET | `/api/services/:name/logs` | **读日志尾部**（`?tail=200`） |
| GET | `/api/groups` | **服务组列表**（含每个成员的实时运行态与聚合计数） |
| POST | `/api/groups` | 新建 / 更新服务组（`members` 顺序即启动顺序；成员必须已注册） |
| DELETE | `/api/groups/:name` | 删除服务组（只删编排，不动任何进程） |
| POST | `/api/groups/:name/start` | **一键启动整组**（按成员顺序串行，逐个等端口就绪） |
| POST | `/api/groups/:name/stop` | **一键关闭整组**（按启动顺序反序，只停面板托管的进程组） |
| GET | `/api/autostart` | **自启动状态**（实现方式 / 开关 / 会自启的组 / 上次编排逐条结果） |
| POST | `/api/autostart/run` | 手动跑一轮自启编排（验证配置用，不改配置） |
| GET | `/api/ops/events` | **运维事件流**（`?limit&level&service&day`；给了 `day` 就从磁盘读那一天） |
| GET | `/api/ops/watchdog` | **看护总览**（逐服务状态 + 汇总 + 通知通道体检） |
| POST | `/api/ops/watchdog/:name` | 开关某个服务的崩溃看护（`{enabled}`） |
| POST | `/api/ops/watchdog/tick` | 立即巡检一轮（不等下一个 5s 周期） |
| POST | `/api/ops/notify/test` | 发一条测试通知（真实 DBus 调用，结果落事件流） |
| GET | `/api/ops/resources` | **资源监控总览**（当前值 + 系统曲线 + 逐服务表含上下行流量 + 告警；`?limit` 控制曲线点数） |
| GET | `/api/ops/resources/:name` | 单个服务的资源曲线与峰值 |
| POST | `/api/ops/resources/tick` | 立即采一轮（不等下一个采样周期） |
| POST | `/api/ops/resources/reset` | 清空历史样本与告警（不动注册表与运行态） |
| GET | `/api/services/:name/icon` | **服务图标**（自动发现；找不到 404 → 前端用占位） |
| PUT | `/api/services/:name` | **编辑注册项**（改端口/命令/描述等；不动进程，不能改名） |
| POST | `/api/services/:name/kill` | 终止 / 杀死进程（按端口反查，任何进程；**保留注册项**） |
| GET | `/api/ports/:port` | 查询端口占用 |
| GET | `/api/info` | 服务端信息 |
| GET/POST/... | `/proxy/:name/*` | 反向代理到注册服务 |

## 设计说明

- **在线状态**：每 3 秒由面板轮询触发批量健康检查（服务端带 3 秒冷却 + 并发合并），
  失败连续计数，卡片变灰、黄点警示。
- **代理**：基于 `http-proxy-middleware`，支持 WebSocket 透传；代理失败会反馈给健康监控。
- **杀死语义**：`kill` 先按端口反查 PID（lsof / fuser / netstat 自动适配），
  `SIGKILL` 成功后**保留注册项**（配置是用户资产，杀掉的是进程不是声明）。
- **启动 / 停止语义**：启动走 `launcher.ts` 的宿主通道（容器内 `nsenter` + `setpriv` 降权），
  端口是就绪判据；停止只杀 `runtime.json` 里记的进程组。设计取舍与已否决的替代方案见
  `.agents/notes/implemented/feature/2026-09-14-panel-launch-services.md`。
- **资源监控**：每 3 秒直读 `/proc`（容器 `pid: host`，看到的就是宿主进程表）采一次内存与 CPU。
  采的是**整棵进程树**而不是托管根 PID —— 面板拉起的根是 `nsenter` 包装进程（约 0.6MB），
  真正的服务在它的子孙里；只读根会把每个服务都报成 0.6MB（实测差三个数量级）。
  只采面板托管且在跑的服务；最近一小时留成环形历史，常驻内存超 1.5GB 或 CPU 超 90%
  会写一条 `resource.mem_high` / `resource.cpu_high` 进事件流（同类告警 10 分钟内只写一次）。
  决策见 `.agents/notes/implemented/feature/2026-10-27-resource-monitor.md`。
- **网络流量**：每 3 秒跑一次 `ss -tinp`（实测 17ms），按 socket 的 `bytes_sent` /
  `bytes_received` 取收发量，再按**服务整棵进程树**的 pid 聚合，与上一次求差得速率。
  只能这样做：`/proc/<pid>/net/dev` 是**网络命名空间级**的，容器里 15 个服务会读到
  同一份整机数字（实测确认）。仅覆盖 TCP（UDP 在内核里没有按 socket 的字节计数器）。
  容器需要 `iproute2`，缺了流量列显示"不可用"而不是 0。
  决策见 `.agents/notes/implemented/feature/2026-10-28-network-traffic-and-render-loop.md`。
- **安全边界**：默认绑定 `localhost`，仅本机访问；killing 由本机用户权限决定。
