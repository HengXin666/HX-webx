# 升级 HX-webx

按 HX-Home `wiki/shared/upgrade-contract.md`。一句话: 换的是 webx 容器, 它管的程序都在宿主的 systemd --user 里, 换版时一个都不停;
新版认不全它们就自动回到上一版。设计与取舍见 `.agents/notes/implemented/feature/2027-01-01-lossless-webx-upgrade.md`
和 `.agents/notes/implemented/feature/2026-12-31-host-guard-and-safe-redeploy.md`

## 产物

- hx-webxd (取代容器的守护进程, #47): `.github/workflows/release.yml` 在 `v*` tag 上构建 `hx-webxd_<tag>_linux_{amd64,arm64}.tar.gz` (二进制 + 面板 `web/`) 和裸二进制 `hx-webxd-linux-{amd64,arm64}`, 各带 `.sha256`, 加 `SHA256SUMS` 和 `install.sh`, 发 GitHub Release

- Docker 镜像 `ghcr.io/hengxin666/hx-webx:<完整 git sha>` (服务端 + 面板), 只由 CI 构建: `.github/workflows/gates.yml` 的 `image` 作业,
  在类型检查, 单测, 真 systemd --user 测试, 假 docker 闸门测试 (job `gates`) 都过了之后构建; main 上的提交推送, PR 只构建不推。
  镜像带 `org.opencontainers.image.revision=<sha>`, `/api/info` 的 `build.commit` 也是它; 另有 `:main` 指向最新一个
- HX-UI 用 workflow 里 `HX_UI_VERSION` 锁定的 Release tgz; 主人机器上不编译任何东西 (契约第 8 条)

## 安装位置

- hx-webxd: `install.sh --version <tag>` (或 `--from <文件|URL>`) 装进 `~/.local/lib/hx-webx/versions/<版本>/` (`hx-webxd` 与 `web/`), `current` / `previous` 软链, unit 在 `$XDG_CONFIG_HOME/systemd/user`
  (`hx-webx.socket`, `hx-webxd.service`, `hx-webxd-safe.service`, `hx-webxd-recover.service`)。换版: `hx-webxd upgrade --from <文件|URL> [--sha256 X]`; 上一版由 `previous` 指着, 只留这两个版本。
  设计见 `.agents/notes/implemented/architecture/2027-01-02-daemon-lifecycle.md`

- 容器 `hx-webx` (compose 项目名固定为 `hx-webx`), 本地镜像 tag:
  - `hx-webx:<短 sha>`: 本次从 GHCR 拉下来的镜像
  - `hx-webx:latest`: 最后一个通过闸门的镜像, 只在切换成功后才移动; `scripts/guard.sh` 拉回容器时用它
  - `hx-webx:previous`: 切换前那个健康的镜像 (保留 1 份), 回滚目标
- 换版: `git pull` 后 `scripts/redeploy.sh [<提交>]` (默认当前 HEAD, 须已在 main 上且 CI 跑完; 默认放进临时 user unit `hx-webx-redeploy-<时间>` 后台跑,
  面板挂了也跑完; `--foreground` 在当前终端跑)
  1. `docker pull ghcr.io/hengxin666/hx-webx:<sha>`, 核对 revision 标签等于 `<sha>`, 打本地 tag `hx-webx:<短 sha>`; 没发布或不符就停, 什么都不动
  2. 正在跑的健康镜像记成 `:previous`
  3. 记下旧 webx 管的 unit (`GET /api/apps/claims`, 旧版没有就读 `/api/apps` 与 `/api/services`), 写到 `~/.local/state/hx-webx/adoption-pre.json`
  4. `docker compose up -d --force-recreate`, 等 `/healthz` (`HX_WEBX_HEALTH_TIMEOUT`, 默认 120s)
  5. 等新 webx 认领第 3 步里此刻仍在跑的每一个 unit (`HX_WEBX_ADOPT_TIMEOUT`, 默认 60s)
  6. 都过了才把 `:latest` 指向新镜像; 任何一步失败回到 `:previous`
- 日志: `~/.local/state/hx-webx/redeploy.log`; 和 `guard.sh` 共用 `redeploy.lock`, 换版时守护不插手

## 状态与版本

hx-webxd: 库 `$XDG_DATA_HOME/hx-webx/hx-webxd.db`, 版本在 `schema_version` 表; 迁移前快照 `snapshots/hx-webxd-*.db`, 换版前快照 `snapshots/pre-upgrade-*.db` (各留 3 份);
换版记录 `$XDG_STATE_HOME/hx-webx/upgrade.json` (`{"schema": 1, ...}`), 库比二进制新时只读运行。以下是旧容器的状态文件:


数据都在卷 `hx-webx_hx-webx-data` (容器内 `/data`), 换镜像不动卷。

| 文件 | 版本号 | 快照 | 读到更新的版本 |
| --- | --- | --- | --- |
| `apps.json` (启动器声明) | `schemaVersion` | 迁移前写 `apps.json.bak-v<旧版本>` (每个版本一份, 不覆盖) | 只读, 不写回; 不认识的键 (顶层与每个条目) 原样保留, 解析不了的条目放进 `rejected` 原样保留; JSON 坏了也只读, 不覆盖 |
| `registry.json` (服务声明) | `version` | 一次性迁移 (`server/src/migrate.ts`) 前写 `<文件>.<步骤>.bak`, 已跑过的步骤记在 `migrations.json` | 未处理 (契约第 3 条缺口) |
| `runtime.json` (托管运行态) | `version` | 无 (派生数据) | 丢弃重建: 正在跑的进程不受影响, 只是面板忘了它们的 pid; 新增字段 `unit` 是可选的, 旧版读写都原样保留 |
| `groups.json`, `reminders.json` | `version` | 迁移前写 `<文件>.bak-v<旧版本>` (每个版本一份, 不覆盖) | 只读, 不写回: 面板改组和提醒回 409, 提醒照样按时响但不落盘; 不认识的键和读不懂的条目原样保留; JSON 坏了也只读; 启动时事件流记 `state.read_only` |
| `launcher-state.json` | 无 | 无 | 只记上次的 `boot_id`, 丢了等于 "宿主新开机", 只会多做一次 autostart |

降级再升级: 新版写的 `apps.json`, `groups.json`, `reminders.json` 被旧版只读使用, 旧版不写它们, 再升级时原样还在
(`server/test/upgrade.test.mjs`, `server/test/state-files.test.mjs` 覆盖); 三个文件共用 `server/src/versionedJson.ts` 的加载器。
要退回旧数据: 停面板编辑, 把对应的 `.bak-v<N>` 拷回原文件名。

被管程序跟着走: 启动器 APP 跑在 `hx-app-<id>.service`, 已装的 user unit 原样用; 面板服务 (`registry.json`) 从这一版起每次新启动进
`hx-app-svc-<name>.service`, 升级前已在 `hxwebx-<name>-<时间>.scope` 里跑的照旧按 pid 接管, 用户下次重启它时才换进 unit, 不打断。

## 回滚

- hx-webxd 自动: 新版本 `--ready-timeout` (默认 60s) 内没报就绪, 或 `--probation` (默认 30s) 内崩溃重启, 换版器切回 `previous`; 切换后 15 分钟内守护进程放弃重启时 `hx-webxd-recover.service` 同样回滚。
  新版本动过 schema 时, 旧版守护进程在开库前用换版前快照恢复。手动: `hx-webxd rollback [--restore-db]`

- 自动: 新镜像 `HX_WEBX_HEALTH_TIMEOUT` 内答不了 `/healthz`, 或 `HX_WEBX_ADOPT_TIMEOUT` 内没认领切换前仍在跑的全部 unit
  (claims 没 ready, systemd --user 不可达, 或缺了某个 unit), 就切回 `hx-webx:previous`, `:latest` 也指回它, 脚本退出码 1, 日志写明缺了哪些 unit
- 闸门关闭的情况 (日志有 `adoption gate off`): 没有 token (`~/.hxwebx/agent-token`), 宿主没有 python3, 或切换前旧 webx 本来就不健康; 这时只看 `/healthz`
- 手动回到上一版: `HX_WEBX_IMAGE=hx-webx:previous docker compose up -d --no-build --force-recreate hx-webx`, 然后 `docker tag hx-webx:previous hx-webx:latest`;
  或回到任意一个 CI 发布过的提交: `scripts/redeploy.sh <旧 sha>` (同样过闸门, 失败回滚)
- 上一版也起不来时退出码 2, `guard.sh` 继续按 `:latest` 重试; 被管程序不受影响

## 会话

- hx-webxd 换版和回滚只重启 `hx-webxd.service`, 监听 fd 一直由 `hx-webx.socket` 持有, 新连接排队不被拒 (VM 实测换版期间 8305 个请求 0 失败); 进行中的请求有 5s 排空, SSE `/api/stream` 会断一次, EventSource 自动重连。被管的 unit 不动

- 重建容器会断掉经 `/proxy/<name>/*` 代理的连接和 WebSocket, 以及面板自己的请求 (容器是 `network_mode: host`, 换版期间端口 36000 有几秒没人监听; 没有排空, 契约第 6 条缺口)。
  客户端恢复: 面板页面轮询, 自动重连; 被代理的页面刷新或由客户端自己重连。2026-12-28 断 hxoa 的事故就是这一条, 换版前先确认没有正在经代理的长连接
- 被管程序 (启动器 APP, 面板服务, 已装 unit) 不断: 进程归 systemd --user, 不在容器的 cgroup 里; 新 webx 起来后按 unit 名和 pid 接管, 不重启它们
- 换版期间点面板上的启停会失败 (面板不在), 稍后重试即可; 期间崩溃的启动器 APP 由 systemd 按各自 `Restart=` 拉起; 面板服务的
  `hx-app-svc-*.service` 是 `Restart=on-failure` (60s 内最多启动 5 次), 也由 systemd 拉起, 新 webx 按新的 MainPID 接管, 闸门照样认领它;
  还在旧 `hxwebx-*.scope` 里的服务没有这层, 要等新 webx 的看护
