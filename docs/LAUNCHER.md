# 启动器: webx 管服务, 也管桌面程序

webx 是遥控器和观察者, 进程归宿主的 systemd --user。webx 崩溃, 被关, 重建, 升级, 它启动的东西都照跑;
webx 回来后按 unit 名重新接管, 不重启它们。决策与放弃的方案见
`.agents/notes/implemented/architecture/2027-01-01-launcher-units-own-processes.md`

## 架构

```
浏览器 ── /api/apps ── AppControl ── UnitDriver ──(nsenter + setpriv)── systemctl / systemd-run / journalctl --user
                         │
                      AppRegistry (data/apps.json)        宿主 systemd --user
                                                             ├─ hx-app-<id>.service   webx 建的临时 service
                                                             ├─ hx-island.service ... 已装 unit (runner=unit)
                                                             └─ app-<desktopId>@*.service  开始菜单起的实例 (只观察)
```

| 文件 | 作用 |
| --- | --- |
| `server/src/apps/types.ts` | 数据形状: `AppSpec`, `Runner`, `UnitStatus`, `AppView` |
| `server/src/apps/spec.ts` | 入口校验: API 请求体与 `apps.json` 条目解析成 `AppSpec`; 声明的 hash |
| `server/src/apps/registry.ts` | `data/apps.json` 读写, 版本迁移与备份 |
| `server/src/apps/units.ts` | 唯一碰 systemd 的地方 |
| `server/src/apps/discover.ts` | 桌面 APP 发现: 菜单项, `~/Apps` 里的 AppImage, 已装的 hx-* unit |
| `server/src/apps/control.ts` | 启停, 重启, 接管, 健康看护, 视图 |
| `server/src/routes/apps.ts` | `/api/apps` |

## 数据

`data/apps.json`:

```json
{
  "schemaVersion": 1,
  "apps": [
    {
      "id": "hx-hako",
      "title": "HX-Hako",
      "kind": "desktop",
      "desktopId": "hx-hako",
      "icon": "/home/hx/.local/share/icons/hicolor/256x256/apps/hx-hako.png",
      "runner": { "type": "transient", "exec": ["/home/hx/Apps/HX-Hako.AppImage"], "restart": "no", "restartSec": 2 },
      "pinned": true,
      "autostart": false,
      "createdAt": 1767225600000,
      "updatedAt": 1767225600000
    },
    {
      "id": "hx-island",
      "title": "HX-Island",
      "kind": "desktop",
      "runner": { "type": "unit", "unit": "hx-island.service" },
      "pinned": true,
      "autostart": false,
      "createdAt": 1767225600000,
      "updatedAt": 1767225600000
    }
  ]
}
```

- `runner.type = transient`: unit 名固定为 `hx-app-<id>.service`, 放在 `app-hx.slice`; `restart` 取 `no | on-failure | always`,
  桌面 APP 默认 `no` (用户关窗口是正常退出), 服务默认 `on-failure`; 另有 `StartLimitIntervalSec=60`, `StartLimitBurst=5`
- `runner.type = unit`: 已安装的 user unit, 重启策略由 unit 自己定, webx 不改它
- `desktopId`: `.desktop` 文件名去掉后缀; 同名的开始菜单实例算这个 APP 在跑
- `autostart`: 宿主新开机后拉起; webx 自己重启不算开机
- `health.url`: 运行时探活, 连续 3 次失败重启
- `data/launcher-state.json` 只记上次的 `boot_id`

## 状态从哪来

一次 `systemctl --user show 'hx-app-*' 'app-*' <runner=unit 的 unit...>` 拿全部字段 (`ActiveState`, `SubState`, `MainPID`,
`NRestarts`, `MemoryCurrent`, `CPUUsageNSec`, `ActiveEnterTimestamp`, `Environment`)。并发请求共用一次, 1s 内的请求直接用缓存,
后台每 5s (`HX_WEBX_APP_TICK_MS`) 巡一次。CPU 百分比由两次读数的 `CPUUsageNSec` 差算出

| systemd | 面板 |
| --- | --- |
| `active` | running |
| `activating` + `auto-restart` | restarting |
| `activating` | starting |
| `deactivating` | stopping |
| 主 unit `failed` | failed |
| 其他 | stopped |

## 接管 (webx 启动时)

1. 读 `apps.json` (旧版本先备份再迁移)
2. 一次 show 拿全部状态
3. 活着的 unit: 接管, 只记 `adoptedAt`
4. 宿主新开机: 拉起 `autostart` 的 APP, 桌面 APP 等 `graphical-session.target`; 同一次开机内什么都不起
5. 有 unit 没声明的 `hx-app-*`: 列为孤儿, 不杀
6. 开始巡检: 健康检查, 延后的自启

## API

返回都是 `{ ok, data }` 或 `{ ok: false, error }`

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/apps` | `{ systemd, apps: AppView[], orphans, checkedAt }` |
| GET | `/api/apps/:id` | `AppView` + `spec` |
| POST | `/api/apps` | 新建, 请求体是 `AppSpec` 去掉时间戳 |
| PUT | `/api/apps/:id` | 修改; 跑着的 transient unit 标 `stale`, 重启后生效 |
| DELETE | `/api/apps/:id` | 还在运行时拒绝 (409) |
| POST | `/api/apps/:id/start` | 幂等; 菜单实例在跑时什么都不做 |
| POST | `/api/apps/:id/stop` | 停掉这个 APP 的全部实例 (含菜单实例) |
| POST | `/api/apps/:id/restart` | `stale` 时按新声明重建 |
| GET | `/api/apps/:id/logs?lines=200` | journald 尾部 |
| GET | `/api/apps/:id/icon` | 已登记 APP 的图标 |
| GET | `/api/apps/claims` | 此刻管着的 unit: `{ systemd, ready, apps: [{id, units}], services: [{name, unit, pid}], orphans, units, checkedAt }`; redeploy 闸门用它 |
| GET | `/api/apps/discover` | 发现结果, 每项带 `registeredAs` (已登记时是 APP id) |
| POST | `/api/apps/import` | `{ keys: string[], pinned?: boolean }`, 返回 `{ imported, skipped }` |
| GET | `/api/apps-icon?path=` | 发现结果里的图标 (路径必须出现在发现结果里) |

## 发现

Go 守护进程的扫描, 整理报告与更新见 `docs/HXAPP.md`

决策见 `.agents/notes/implemented/feature/2027-01-01-launcher-desktop-discovery.md`

- 用户菜单项 `~/.local/share/applications/*.desktop`: AppImage, `~/Apps` 下的程序, 或 hx 开头的
- `~/Apps` 里没有菜单项的 AppImage, 带版本号的副本和软链归为一个
- `~/.config/systemd/user/hx-*.service` 中没被认领的, 作为后台服务
- 菜单项与 unit 命令行完全相同 (如 HX-Island) 时用 `runner: unit`, 不另起一份

`AppView` 里的占用: `memoryBytes` (各实例 `MemoryCurrent` 之和), `cpuPercent` (占一个核的百分比), `nRestarts` (systemd 重启次数)

## 界面

`/apps`, 决策见 `.agents/notes/implemented/feature/2027-01-01-launcher-ui.md`

- 搜索 (`/` 聚焦, 回车启动或打开第一个匹配), 按桌面程序 / 服务 / 运行中筛选, 置顶区在前
- 磁贴: 图标角上的状态点, 状态文字, 内存与 CPU, 第一动作一键 (启动 / 打开), 重启, 停止, 日志
- 日志停靠在网格右侧, 不遮挡网格; 发现在网格上方就地展开, 勾选后导入
- 地址带全部视图状态: `?q`, `?kind`, `?log=<id>`, `?discover=1`

## 解耦的证据

`server/test/apps-systemd.test.mjs` 在 CI 的真 systemd --user 上跑:

1. 起 webx, 建 APP 并启动; 断言 APP 不是 webx 的后代, cgroup 在自己的 unit 里
2. `SIGKILL` webx; 断言 unit 仍 active, 同一个 pid 还在
3. webx 不在时 `SIGKILL` APP; 断言 systemd 把它拉回 (`NRestarts=1`)
4. 再起 webx; 断言接管, pid 不变, 没有再重启, 日志从 journald 读得到

## 升级

完整说明见 `docs/UPGRADE.md`, 决策见 `.agents/notes/implemented/feature/2027-01-01-lossless-webx-upgrade.md`

- **webx 自己**: `scripts/redeploy.sh` 拉 CI 构建的镜像, 记下旧 webx 的 `/api/apps/claims`, 切换后新 webx 必须过 `/healthz` 并认领其中仍在跑的每个 unit,
  否则回到 `hx-webx:previous`。启动器的 APP 全在 systemd 里, 切换期间零停机
- **apps.json**: `schemaVersion` 只增不减。新版第一次读到旧文件时先写 `apps.json.bak-v<N>`, 再逐级迁移, tmp + rename 落盘;
  回滚到旧版时它看到更高的版本只读运行不写回; 不认识的键原样写回, 所以降级再升级不丢数据
- **面板服务**: 新启动进 `hx-app-svc-<name>.service` (`Restart=on-failure`, `RestartSec=2`, 60s 内最多启动 5 次; webx 不在时崩溃也由 systemd 拉起,
  看护每轮跟随新的 MainPID, systemd 放弃后才按熔断接手; `RemainAfterExit=yes`, 守护化的子进程留在 cgroup);
  已在 `hxwebx-*.scope` 里的按 pid 接管, 下次启动时迁入。这些 unit 算服务认领的, 不是孤儿
- **被管 APP**: AppImage 换新文件 (主人习惯的软链 `HX-Pxy.AppImage -> HX-Pxy-x.y.z.AppImage`), 然后在面板点重启
