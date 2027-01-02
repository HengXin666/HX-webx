# Agent Note: hx-webxd 的应用管理: hxapp.json 清单, 只读扫描, 按 AppImage 软链布局更新和回滚, 删除只进回收站

Status: implemented

## Problem

#47 要 hx-webxd 把主人散在各处的 HX-* 桌面应用登记到一处并管起来: `~/Apps` 里的 AppImage (带版本号的文件加一个软链),
`~/Apps/.old` 的旧版本, 开始菜单项, `hx-*.service` (有的在 `~/.config/systemd/user`, cmake 装的在 `~/.local/share/systemd/user`),
有的应用 (HX-MiteMite) 自带 `update.sh`。Node 启动器只会发现和导入 (见 .agents/notes/implemented/feature/2027-01-01-launcher-desktop-discovery.md),
不会更新, 也说不出哪些文件是重复的, 过时的, 或菜单项指向已不存在的程序。

## Decision

1. **清单 `hxapp.json`, 版本化, 在边界解析** (internal/hxapp): `launch` 是 AppImage / 已装 unit / 命令三选一, `health` 是 D-Bus / 端口 / 进程三选一,
   都是 Go 的和类型接口, 解析后不存在 "两个都有" 或 "都没有"; 未知键报错; 版本高于本程序的格式拒绝。更新源是 GitHub 发布 (资产 glob, SHA256SUMS)
   加可选的应用自带脚本; 只有 GitHub 时必须是 AppImage 且有资产 glob; 发布里的脚本必须有 sums 才允许。清单以 `hxapp.Marshal` 的规范形式存进库 (`app_manage` 表, schema v3)。
2. **布局与 HX-UI-Qt 的 `hx-appimage-install.sh` 相同**: `$APPS_DIR/<App>-<ver>-<arch>.AppImage` 是版本, `$APPS_DIR/<App>.AppImage` 软链是稳定名,
   被替换的进 `$APPS_DIR/.old`。应用的 transient unit 跑软链, 所以更新后重启就是新版本, 守护进程和应用自己的脚本看到的是同一份状态; 已装版本从软链目标的文件名读, 不另存真相。
3. **扫描只读** (appmgr.Scan): 读目录, `.desktop`, unit 文件, 一次 `systemctl --user list-units 'hx-*.service'`, `/proc/*/exe` (AppImage 运行时进程的 exe 就是那个文件);
   按 "AppImage 名去掉版本号和架构, 小写" 归成候选, 菜单项和 unit 跑同一个程序 (解析软链后) 就并为一个。报告六类: 未登记, 重复 (没有软链时的多个版本, 或多个菜单项),
   旧版本 (有软链时 `~/Apps` 里的其他版本, `.old` 里超过最新 3 个的), 孤儿菜单项 (Exec / TryExec 找不到), 孤儿 unit (ExecStart 找不到或是没填的 `@模板@`, 或没人认领的 `hx-app-*`), 断开的软链。
4. **删除是单独的显式动作, 只进回收站** (appmgr.Trash): 只收一次新扫描报告里列为可移走的文件, 有一个不在就整批拒绝, 什么都不动;
   移进 freedesktop 回收站 (`$XDG_DATA_HOME/Trash`, 先独占写 `.trashinfo` 再 rename), 主人能在文件管理器里还原; 跨文件系统时报错, 不复制删除。更新也不清理 `.old`, 由扫描提示。
5. **更新** (appmgr.Update): 先问 GitHub (带 ETag, 304 不耗配额; 可选令牌只发给 API 主机; 限流报恢复时间), 不比已装的新就不动。有脚本就跑脚本 (发布里的脚本先按 sums 校验);
   否则下载到 `$APPS_DIR` 里的临时文件, 校验大小和 sha256 (GitHub 的 `digest` 优先, 再看 SHA256SUMS, 都没有就标 unverified), rename 成资产名, 新建软链后一次 rename 盖过旧软链;
   旧软链是普通文件时先硬链到 `.old`。所有网络调用有超时和大小上限 (API 30s / 4 MiB, 脚本 512 KiB, AppImage 2 GiB / 20 分钟)。
   只有用户要求且应用的 unit 正在跑时才重启; 从不因更新启动一个停着的应用。
6. **回滚**: 脚本声明了 `rollback` 就交给脚本; 否则软链回到记下的上一版本 (没记就取 `.old` 里本应用最新的), 当前版本进 `.old`, 所以再回滚一次就是撤销。
7. **接口**: `appmgr.Manager` 是 HTTP API (PR 3) 要调的服务: Scan, List, Get, Register, RegisterFile, RegisterCandidate, Check, Update, Rollback, Remove, Trash。
   CLI `hx-webxd app ...` 直接用它; 写命令拿数据目录的写锁, 守护进程在跑时被拒绝 (单写者), scan 和 list 只读打开库。
   守护进程在跑时同样的动作走它的 `/api/apps/scan|register|{id}/check|update|rollback|trash` (见 .agents/notes/implemented/architecture/2027-01-02-console-served-by-daemon.md), 登记后立刻交给看护者。
   注销只有 `store.UnregisterApp` 一个函数, CLI 和 `DELETE /api/apps/{id}` 共用。
   登记从扫描候选来时, 只有版本文件没有软链的 AppImage 会在旁边新建软链 (只增不删)。

## Consequences

- CLI 在守护进程运行时只能 scan / list, 写操作走守护进程的 API; 守护进程停着时用 CLI 登记的应用, 下次启动时交给看护者
- 主人自己的 update.sh 和 hx-webxd 的下载安装走同一个布局, 两边混用不会打架; 但 hx-webxd 的下载安装不写 `swap.json`, 不做应用自己的 "新版确认" 守卫, 需要守卫的应用应声明 `update.script`
- `.old` 会慢慢长, 靠扫描报告和 `app trash` 由主人决定
- 脚本以主人的权限运行, 只来自本机路径或经 sums 校验的发布资产

## Alternatives considered

- **什么都不做, 继续用 Node 启动器的发现 + 各应用自己的 update.sh**: 已经能导入, MiteMite 的脚本也很完善。但 #47 要的是一处管理;
  Node 的发现没有整理报告, 没有更新检查, 没有回滚, 而且随 Node 服务端一起被 Go 守护进程取代
- **复用 `hx-appimage-install.sh` 当唯一安装器 (守护进程只 exec 它)**: 一套逻辑, 带自检和新版确认。但它要先从发布下载自己, 只适合发布里带它的应用 (Island 没有),
  守护进程就得同时懂 "有安装器" 和 "没有" 两种; 现在清单的 `update.script.asset` 正好表达 "用它", 没有时由 hx-webxd 按同一布局自己装
- **守护进程自己的版本目录 (`$XDG_DATA_HOME/hx-webx/versions/<id>/`)**: 完全归守护进程, 不碰 `~/Apps`。但主人的菜单项, 默认打开方式, 各应用的 update.sh 都认 `~/Apps/<App>.AppImage`,
  两个位置会各有一份 "当前版本", 正是要整理掉的那种重复
- **清单用宽松解析 (忽略未知键, 缺省推断)**: 对旧清单更宽容。但清单是应用作者写的契约, 错字 (`singleInstanse`) 静默失效比报错更难查; 格式升级靠 `hxapp` 版本号
- **扫描时自动清理旧版本 (像安装脚本那样保留最新 3 个)**: 省事。但 #47 明确要求删除必须是单独的显式动作; 自动删还会误删主人故意留的版本
- **`rm` 代替回收站**: 更简单, 不用写 trashinfo。但删错无法还原; 回收站是主人本来就会用的还原路径
- **GitHub 无条件 GET, 不存 ETag**: 少一列缓存。但无令牌时 60 次/小时, 定期检查几个应用很快就被限流; 304 不计配额
