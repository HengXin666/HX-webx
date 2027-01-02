# hxapp.json: 让 hx-webxd 认得一个 HX-* 应用

每个 HX-* 仓库在根目录放一份 `hxapp.json` (也可以随 Release 发), `hx-webxd app add --manifest hxapp.json` 就能登记, 运行, 更新它。
格式由 `internal/hxapp` 解析, 决策见 `.agents/notes/implemented/feature/2027-01-02-app-manager.md`

## 例子

HX-MiteMite (AppImage, 自带 update.sh):

```json
{
  "hxapp": 1,
  "id": "hx-mitemite",
  "name": "HX-MiteMite",
  "icon": "hx-mitemite",
  "desktopId": "hx-mitemite",
  "launch": { "appimage": { "name": "HX-MiteMite" } },
  "singleInstance": true,
  "update": {
    "github": { "repo": "HengXin666/HX-MiteMite", "asset": "HX-MiteMite-*-x86_64.AppImage", "sums": "SHA256SUMS" },
    "script": { "asset": "update.sh", "rollback": ["rollback"] }
  },
  "health": { "process": "hx-mitemite" }
}
```

HX-Tokei 的守护进程 (自己装的 user unit, D-Bus 服务):

```json
{
  "hxapp": 1,
  "id": "hx-tokeid",
  "name": "HX Tokei",
  "kind": "service",
  "launch": { "unit": "hx-tokeid.service" },
  "update": { "github": { "repo": "HengXin666/HX-Tokei", "asset": "HX-Tokei-*-x86_64.AppImage", "sums": "SHA256SUMS" }, "script": { "asset": "hx-appimage-install.sh" } },
  "health": { "dbus": "org.hx.Tokei1" }
}
```

## 字段

| 键 | 必填 | 说明 |
| --- | --- | --- |
| `hxapp` | 是 | 格式版本, 现在是 `1`; 更高的版本被拒绝, 不猜 |
| `id` | 是 | 小写字母, 数字, `.` `-`, 不以 `svc-` 开头; transient unit 名是 `hx-app-<id>.service` |
| `name` | | 显示名, 默认 id |
| `kind` | | `desktop` (默认, 关窗口是正常退出, 不重启) 或 `service` (崩溃重启) |
| `icon` | | 图标主题名或绝对路径 |
| `desktopId` | | `.desktop` 文件名去掉后缀; 从开始菜单起的实例算这个应用 |
| `launch` | 是 | 三选一, 见下 |
| `singleInstance` | | `true` 时已有实例 (含菜单起的) 就不再起 |
| `update` | | 没有就不由 hx-webxd 更新 |
| `health` | | 三选一: `{"dbus": "org.hx.Tokei1"}`, `{"port": 36123}`, `{"process": "hx-mitemite"}` (comm, 最多 15 字符) |

`launch`:

- `{"appimage": {"name": "HX-Foo", "args": []}}`: 跑 `$APPS_DIR/HX-Foo.AppImage` (默认 `~/Apps`), 这是指向 `HX-Foo-<版本>-<arch>.AppImage` 的软链,
  与 HX-UI-Qt 的 `hx-appimage-install.sh` 同一布局; 版本号从软链目标的文件名读
- `{"unit": "hx-island.service"}`: 应用自己装的 user unit, hx-webxd 只启停和观察, 不改它
- `{"command": ["/abs/path", "arg"]}`: 绝对路径的命令, 跑在 transient unit 里

`update`:

- `github`: `repo` (owner/name), `asset` (资产名的 glob, 必须正好匹配一个), `sums` (发布里的 `SHA256SUMS` 资产名), `prerelease` (允许预发布)
- `script`: 应用自己的更新脚本, `path` (绝对或 `~/` 开头) 或 `asset` (发布里的资产, 必须有 `github.sums` 且校验通过才跑), `args`, `rollback` (回滚时的参数)
- 只有 `github` 时必须是 `launch.appimage` 且有 `asset`: hx-webxd 自己下载安装
- 有 `github` 时先比版本, 不比已装的新就不动 (`--force` 例外); 只有 `script` 时每次都跑脚本
- 脚本的环境带 `APPS_DIR`, `HOME`, `HX_WEBX_APP=<id>`, 最长 20 分钟, 输出只留末尾

未知的键一律报错, 错字不会被静默忽略

## 命令

```
hx-webxd app scan                       只读: 候选应用和整理报告 (未登记, 重复, 旧版本, 孤儿菜单项, 孤儿 unit, 断开的软链)
hx-webxd app add --manifest hxapp.json
hx-webxd app add --from <scan 的 key> [--id ID] [--repo owner/name [--asset GLOB] [--sums SHA256SUMS]]
hx-webxd app list | check ID | update ID [--force] [--restart] | rollback ID [--restart] | remove ID
hx-webxd app trash PATH...              把 scan 标 * 的文件移进 ~/.local/share/Trash (可在文件管理器里还原)
```

- scan 不写任何东西; 删除只有 `app trash` 一条路, 只收 scan 报告里的文件, 移进回收站, 从不 `rm`, 从不自动做
- 下载安装: 下到 `$APPS_DIR` 里的临时文件, 校验大小和 sha256 (GitHub 的 `digest` 或 `SHA256SUMS`; 发布没给就标 unverified),
  改名成资产名, 一次 rename 切软链; 被替换的版本移进 `$APPS_DIR/.old`, 供 `rollback`; `.old` 不自动清理, 超过 3 个时 scan 报旧版本
- 只有 `--restart` 且应用的 unit 正在跑时才重启它; 停着的应用不会被更新拉起
- GitHub API 带 ETag, 没变时是 304, 不耗配额; 不需要令牌, 有 `HX_WEBX_GITHUB_TOKEN` (或 `GITHUB_TOKEN`) 时带上; 限流时报何时恢复
- 守护进程在跑时它独占数据目录的写锁, 写命令 (add, update, rollback, remove) 会被拒绝, 改用它的 API (下一节); scan 和 list 只读, 照常可用

## 守护进程的 API

面板的 启动器 → 整理与更新 用的也是这几条; 回包是 `{ ok, data }`, `data` 与 CLI 的 `--json` 相同

```
GET    /api/apps/scan                                  候选与整理报告
POST   /api/apps/register      {key, id?, repo?, asset?, sums?}   等同 app add --from
POST   /api/apps/<id>/check
POST   /api/apps/<id>/update   {force?, restart?}
POST   /api/apps/<id>/rollback {restart?}
POST   /api/apps/trash         {paths: [...]}          只收 scan 报告里可移走的文件
DELETE /api/apps/<id>                                  等同 app remove, 在跑时 409
GET    /api/apps                                       每个应用带 managed {version, latest, source, previous, updatable}
```
