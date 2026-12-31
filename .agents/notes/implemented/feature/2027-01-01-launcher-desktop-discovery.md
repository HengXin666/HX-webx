# Agent Note: 桌面 APP 从菜单项, ~/Apps 和已装 unit 里发现, 一键导入

Status: implemented

## Problem

主人的 HX- 桌面程序多是 `~/Apps/*.AppImage`, 大多有 `~/.local/share/applications/*.desktop`, 其中几个 (HX-Island) 还有自己的
user unit, 几个后台进程 (hx-tokeid, hx-pxy-client-daemon) 只有 unit 没有菜单项。手填 exec 路径, unit 名, 图标路径既慢又容易错;
同一个程序被认成两份 (菜单项一份, unit 一份) 会导致启动器起第二个实例。

## Decision

1. 发现只读宿主文件, 不 exec (server/src/apps/discover.ts), 三个来源:
   - 用户菜单项: `Type=Application`, 非 `Hidden`, Exec 是绝对路径, 且是 AppImage, 在 `~/Apps` 下, 或 id / Name 以 hx 开头;
     `TryExec` 不存在的跳过; `NoDisplay` 的照样列出 (HX-Island 就是), 标 `hidden`; 只读 `[Desktop Entry]` 段, 不被 Desktop Action 的 Exec 覆盖;
   - `~/Apps` 里没有菜单项的 AppImage: 带版本号的多个副本 (`HX-Pxy-0.3.23-x86_64.AppImage`) 与软链 (`HX-Pxy.AppImage`) 归为一个,
     软链优先, 其次最新;
   - `~/.config/systemd/user/hx-*.service` 中没被上面认领的: 作为 `kind: service`, `runner: unit`; webx 自己的, 测试机, `-fallback` 不列。
2. **菜单项与 unit 只在命令行完全相同时才算同一个程序** (argv0 解析软链后比较, 其余参数逐个相等):
   HX-Island 的 unit 就是 `ExecStart=/home/hx/Apps/HX-Island.AppImage`, 认成 `runner: unit`; `hx-top-record.service` 虽然跑同一个
   AppImage 但带记录参数, 是另一个东西, 不能把 HX-Top 的启动交给它。
3. 图标按 hicolor 主题 (先 `~/.local/share/icons`, 再 `/usr/share/icons`), 大尺寸优先, 再找 pixmaps; unit 按名字逐段缩短去找
   (`hx-archguard-agent` → `hx-archguard`)。图标只经 `/api/apps-icon` (路径必须是本次发现结果里的图标) 和 `/api/apps/:id/icon` 送出,
   只认图片扩展名, 不超过 2 MB。
4. 导入 (`POST /api/apps/import { keys }`): 已登记的 (同 desktopId, 同 unit, 同 argv0) 跳过, id 撞名加 `-2`; 导入默认置顶。
   发现结果缓存 10s。

## Consequences

- 主人机器上实测 (只读拷贝的菜单项与 unit 文件): 17 个桌面程序, 8 个 hx-* 后台 unit, HX-Island 认成已装 unit, HX-Top 不会被交给记录用的 unit。
- 新装的 AppImage 只要放进 `~/Apps` 或有菜单项, 下次打开发现面板就在。
- 不扫 `/usr/share/applications` 与 flatpak: 那是系统程序, 不归这个启动器。

## Alternatives considered

- **什么都不做, 让用户手填**: 实现为零, 用户完全掌控。但每个 AppImage 要手抄路径, unit 名和图标, 而且最容易出的错 (同一程序登记两份) 没人拦。
- **按 argv0 匹配 unit**: 更宽松, 能认出带参数的 unit。实测把 HX-Top 认成了 `hx-top-record.service`, 点 HX-Top 会去重启记录进程; 宁可少认, 不可认错。
- **调用 `gio` / `xdg` 工具或 KDE 的 KService 解析菜单**: 解析更完整 (本地化, 菜单分类)。但要在宿主上 exec 额外工具, 容器里又要 nsenter;
  本仓用到的键很少, 自己解析几行就够。
- **也扫系统菜单项**: 能当通用启动器用。但会把几百个系统程序塞进来, 淹没主人自己的 HX- 程序, 与 "简单" 相反。
