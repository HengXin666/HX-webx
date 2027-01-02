# Agent Note: hx-webxd 直接托管 React + HX-UI 面板, 面板跟上新的 `/api`, 应用管理走守护进程

Status: implemented

## Problem

#47 用 Go 守护进程 hx-webxd 取代 Node 服务端, 但 Web 面板 (`web/`, React + HX-UI) 要保留, Web 部署继续支持。
PR 3 (.agents/notes/implemented/architecture/2027-01-02-api-compat-layer.md) 接上了旧 `/api`, 路由表里有几处 "改形状" 和 "去掉", 面板还对着 Node 的形状:
`/api/apps` 的回包, 提醒, 资源历史, 桌面条目发现与导入, 看护明细。面板也没有人托管: Node 服务端以前顺带发 `web/dist`。
另一边, 应用管理 (.agents/notes/implemented/feature/2027-01-02-app-manager.md) 只有 CLI, 写命令要数据目录的写锁, 守护进程在跑时拿不到, 等于守护进程在跑就不能登记和更新。
`web/package.json` 还用 `file:` 指向主人机器上的 HX-UI 检出, 沙箱和 CI 之外装不上。

## Decision

1. **`serve --web-root <dir>` 托管构建好的面板** (`internal/webui`): `/api` `/proxy` 以外的路径交给它, 它们的未知路由仍答 JSON 404 给 Agent。
   真实文件直接发; 没有扩展名的路径 (或浏览器要 HTML) 回退 `index.html`, 所以深链接, 硬刷新, 前进后退都落在同一个 SPA;
   带扩展名又不存在的路径 (丢了的 chunk) 答 404, 不把 HTML 发给 script 标签。`assets/` 下是 Vite 的内容哈希文件, `Cache-Control: public, max-age=31536000, immutable`;
   其他 (含 `index.html`) `no-cache`, 按 Last-Modified 重验。有 `.br` / `.gz` 同名文件且客户端接受时发预压缩版本 (先 br), 带 `Vary: Accept-Encoding`。
   目录用 `os.Root` 打开, 符号链接逃不出根; 启动时没有 `index.html` 就记一条警告, 不托管面板, API 照常 (unit 总是传 `--web-root <current>/web`, 只带二进制的发布若因此退出, 正常和安全模式会一起崩溃循环; 见 .agents/notes/implemented/architecture/2027-01-02-daemon-lifecycle.md)。面板本身不受认证保护 (它自己有登录页), 它调的 `/api` 照旧受保护。空参数不托管面板
2. **面板只改 API 变了的地方**:
   - `/api/apps` 的新形状在数据层换成瓦片要画的视图 (`web/src/data/appsWire.ts`), 状态直接取 unit 的 ActiveState; 守护进程不发应用图标, 瓦片画类型图标
   - 提醒页和导航项删掉, 旧的 `/reminders*` 地址改写到 设置 / 关于, 那里一行写着 "已移到 HX-Island"
   - 资源页改成逐个 unit 的记账 (内存, CPU 时间, 任务数, 取自快照里服务的 `run` 和 `/api/apps` 的 `status`); CPU 占比由面板用两次 `cpuNanos` 读数之差算 (`web/src/domain/cpu.ts`); 不再有宿主曲线和历史
   - 看护页读两个看护者的 unit 状态 (`items` 是 `supervise.Status`), 汇总数字按守护进程给的四个
   - 启动器的 "发现本机程序" 换成 "整理与更新" (`?tidy=1`, 旧的 `?discover=1` 也认), 见第 3 条
3. **应用管理进守护进程** (`internal/api/appmgr.go`): `GET /api/apps/scan`, `POST /api/apps/register {key, id?, repo?, asset?, sums?}`,
   `POST /api/apps/{id}/check|update|rollback {force?, restart?}`, `POST /api/apps/trash {paths}`; 守护进程用自己的库和同一个 systemd 驱动建 `appmgr.Manager`,
   调用一个一个排队 (Manager 不是并发安全的)。`GET /api/apps` 给每个有管理记录的应用加 `managed {version, latest, source, previous, updatable}`, 顶层加 `manager` `managerReason` `unitsReason`。
   注销只有一个函数 `store.UnregisterApp` (声明, 管理记录, 看护记录一起删), `DELETE /api/apps/{id}` 和 `hx-webxd app remove` 都走它; 原来只删声明的 `DeleteApp` 去掉
4. **快照改为推送触发** (`web/src/data/stream.ts`): 登录后开 `EventSource('/api/stream')`; `snapshot` 事件的 ETag 和手里的不同才拉一次快照, `ops` 事件让事件页, 通知中心, 看护明细重拉。
   流连着时核心键的轮询放慢到 30s 兜底, 流断开 (浏览器按 `retry` 自己重连) 时恢复 3s 的 ETag 轮询, 所以流坏了面板只是退回旧行为
5. **`@hx/ui` 从发布版装**: `web/package.json` 指向 HX-UI 的 GitHub 发布 tarball (与 CI 镜像任务用的 2.31.0 相同), `npm ci` 在任何机器上可复现;
   面板挂上 HX-UI 的 `MotionProvider`, 不然 `StatefulButton` 一类 `m.*` 组件在第一次状态变化后什么都不画

## Consequences

- 一个进程同时发面板和 API, 同源, 会话 Cookie 和 SSE 不用跨域; 开发时 `npm run dev` 的 Vite 代理照旧
- 换面板要重启守护进程 (它拿着目录句柄); 安装流程 (PR 4) 决定 `--web-root` 指向哪里
- 资源页没有历史曲线和宿主总量了, 只有此刻的 unit 记账
- 守护进程在跑时 `hx-webxd app add|update|...` 仍被写锁拒绝, 错误信息指向对应的 `/api/apps/...`
- 应用管理用守护进程的环境 (HOME, APPS_DIR, HX_WEBX_GITHUB_TOKEN); `--no-units` 时扫描不看已加载的 unit, 更新不重启
- 缺的 HX-UI 组件: 无。用到的都是现有的 Item, StatefulButton, ConfirmDialog, Switch, Badge, DataTable

## Alternatives considered

- **什么都不做, 让面板继续跑在 Node 上, 或由别的 Web 服务器发**: 面板一行不改。但 Node 服务端正在被去掉, 另起一个 nginx 又多一个进程和一份配置, 还要处理 `/api` 反代和 SSE 缓冲
- **复用 `http.FileServer` 加一个回退**: 标准库现成。但它不区分 "丢了的 chunk" 和 "页面路由", 不设缓存头, 不发预压缩文件, 目录列表还要另外关; 要补的比自己写的还多
- **把 `web/dist` 用 `go:embed` 编进二进制**: 单文件部署, 版本永远对上。但 Go 构建就得先跑 npm 和 HX-UI, CI 的 Go 任务和面板构建绑死; Web 部署也失去单独换面板的能力
- **服务端改回 Node 的形状 (在 Go 里拼 `AppView`)**: 面板一行不改。但 Node 的视图里有 `origin` `health` `orphans` 这些 Go 没有来源的字段, 只能编; 形状的转换放在面板的数据层, 只有一处
- **CLI 在守护进程运行时绕过写锁直接写库**: 少几个路由。但单写者是库的前提 (PR 1), 两个写者同时改 `apps` 会丢更新, 看护者也看不到新登记的应用
- **只用 SSE, 去掉轮询**: 少一个定时器。但 SSE 会被代理缓冲或断开, 断开时面板会静止在旧数据上; 保留慢速 ETag 轮询, 304 几乎不花钱
- **在面板里手搓更新进度, 回收站确认等一次性组件**: 更贴合。但仓库规矩是只用 HX-UI, 现有组件够用
