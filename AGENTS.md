# HX-Webx — 本地服务发现与注册中心

Node + Express 服务端 (`server/`) + React/Vite 前端面板 (`web/`), 跑在容器 `hx-webx` 里
(`network_mode: host` + `pid: host` + `privileged`, 端口 36000)。

## 布局

| 路径 | 作用 |
| --- | --- |
| `server/src/registry.ts` | 服务【声明】注册表, 落盘 `data/registry.json` |
| `server/src/runtime.ts` | 【派生】运行态 (面板启动过的 PID/日志), 落盘 `data/runtime.json` |
| `server/src/launcher.ts` | 宿主执行适配器: 通道探测 / nsenter 降权 / 进程组终止 / 日志读写 |
| `server/src/serviceControl.ts` | 启动、停止、日志的业务逻辑 (路由层只做 HTTP 语义) |
| `server/src/health.ts` | 在线状态缓存 (每 3s 批量健康检查) |
| `server/src/routes/api.ts` | `/api` 注册发现与生命周期接口 |
| `server/src/routes/proxy.ts` | `/proxy/<name>/*` 反向代理 |
| `server/src/apps/` | 启动器: 声明 `data/apps.json`, 进程归 systemd --user (`hx-app-<id>.service`), 见 `docs/LAUNCHER.md` |
| `web/src/` | 面板 (卡片 / 注册弹窗 / 日志弹窗) |
| `cmd/hx-webxd/` | Go 守护进程 (取代 Node 服务端, #47): `serve` / `import --from <旧 data>` / `check` |
| `internal/` | 守护进程的包: 领域模型 (`service` `group` `app` `notify` `secret` `event`), `store` (SQLite), `legacy` (导入旧 JSON), `daemon` (监听与装配) |
| `internal/units` | 守护进程里唯一和 systemd --user 说话的包 (驱动, slice 文件); `internal/supervise` 是服务与应用两个看护者 (接管, 启停, 熔断) |
| `internal/api` | 守护进程的 HTTP: 旧 `/api` 契约, `/proxy` 代填凭据, 面板认证, 脱敏, SSE `/api/stream`; `internal/alert` 是通知路由 (渠道, 规则, 免打扰, 限流) |
| `internal/hxapp`, `internal/appmgr` | 应用管理: `hxapp.json` 清单, 只读扫描与整理报告, 登记, GitHub 发布更新与回滚, 只进回收站的删除; CLI `hx-webxd app ...` 与 `/api/apps/scan|register|...`, 见 `docs/HXAPP.md` |
| `internal/webui` | `serve --web-root web/dist`: 托管面板, 非 `/api` `/proxy` 路径回退 index.html, 哈希资源长缓存, 预压缩 |
| `client/qt/` | Qt6 托盘客户端 `hx-webx-client` (HX-UI-Qt): 关窗藏托盘, 托盘起停固定的服务与应用, 自更新 AppImage, 见 `client/qt/README.md` |
| `internal/lifecycle` | 守护进程自己的生命周期: 安装布局, unit 文件 (`hx-webxd unit-files`), 退出标记, `upgrade` / `rollback` / `recover`; `internal/sd` 是 sd_notify 与 socket 激活 |
| `install.sh` | 用户级安装 hx-webxd (CI 产物, 不编译), `--uninstall [--purge]` |
| `docs/AI-INTEGRATION.md` | 给 AI / 脚本的接入手册 |
| `docs/UPGRADE.md` | 换版: `scripts/redeploy.sh` 的健康与接管闸门, 回滚, 状态版本 |
| `.agents/notes/` | 决策记录 (见下) |

## 常用命令

```bash
npm run setup       # 安装 server + web 依赖
npm run dev:server  # 服务端 (tsx watch)
npm run dev:web     # 前端 (vite, 代理 /api 与 /proxy 到 3000)
npm run typecheck   # server + web 类型检查
npm run build       # 构建两端
npm run verify-notes # 决策记录门禁
go vet ./... && go test ./...   # hx-webxd
```

## Decision records live in .agents/notes

A change is non-trivial when it alters behavior, architecture, a contract shared across
files or packages, process or tooling, testing strategy, or an on-disk, wire, or
configuration format. Every non-trivial change adds or updates one Agent Note in the
same commit; a purely mechanical local edit is exempt.

1. Before changing a declaration, look for the note cited beside it — a path under
   `.agents/notes`, usually in a comment or JSDoc clause. Read it first: it records what was
   already rejected and why.
2. Prefer updating the note that already owns the decision. Rewrite stale facts in place;
   do not append change history, and never rewrite a note into a different decision —
   supersede it and cross-link both.
3. A new direction starts in `.agents/notes/proposed/{class}/`; on landing it becomes
   `implemented/{class}/` in the same commit, stated in the present tense, and cited from the
   code it governs (see item 1). Cite it once, where a reader would otherwise remove the
   constraint.
4. Every active note carries `## Alternatives considered`, including a "do nothing or
   reuse" option, each rival given its strongest argument before it is dismissed.
5. When a note is fully superseded, move it with `npm run notes:archive`; when a rejected
   proposal no longer prevents a plausible mistake, delete it.

Run `npm run verify-notes` before pushing. A guarded source change with no note in the
same change fails CI; to exempt one deliberately, write `.agents/notes/NOTE-EXEMPT.md`
containing `note-exempt: <why this change needs no note>`.
