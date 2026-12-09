# Agent Note: 面板按 "本机部署与监控平台" 重排: 侧栏信息架构, 全视图 URL, 单一轮询数据层

Status: implemented

## Problem

用户原话 (issue #1 / #3): 「用 HX-UI 对其前端交互进行重构 ... 保留其所有功能并进行全面优化 ... 定位类似于一个单机整体的临时服, 或者本地服务部署监控平台 ... 资源占用要尽可能低」, 以及跨项目规则「every front end must put view state in URL path params (deep-linkable) ... use the HX-UI library fully, no raw native-HTML styling, no black-accent look」.

原面板有四个结构性缺口:

- 构建坏了: 代码写给 HX-UI 0.18/1.x, 磁盘上的库已是 2.12, `AppFrame` / `StatCard` / `LogViewer` 等 15 个组件在 2.x 里不存在, 任何一次重建都会失败; 旧产物 10.6 MB, 其中 7 MB 是用不到的 Monaco worker.
- 视图状态不在地址里: 弹窗, 选中的服务, 日志, 筛选, 排序全是 React state; 单个服务没有地址, 跨页 "看日志" 靠 `/services?q=<名字>` + 弹窗冒充详情页, 还会丢掉原来所在的页面.
- 轮询: 每页每 3s 拉 5 个接口约 103 KB (约 3 GB/天/标签页), 标签页隐藏也不停; 提醒与资源页又各自起计时器; 一次刷新要靠 App 手工把 30 个函数传给动作 hook.
- 同一件事多处入口且判据不一: 看护开关 (卡片和运维表), 自启开关 (组弹窗和自启页), 总览标题按 `health.dead` 计数而清单按 attention 计数 (截图里 "0 个服务需要处理" 配一条错误); 卡片 14 个按钮, 移除 / 终止 / 杀死与启动同级; 每张卡片的图标 404 后重试 5 次.

## Decision

1. **路由**: `web/src/route.ts` 是路径与页面的唯一映射 (纯函数, `npm --prefix web run test:route` 断言互逆), `web/src/router.tsx` 只做 history 订阅与 `<Link>`.
   - 视图进路径: `/overview`, `/services`, `/services/new`, `/services/:name/{overview|logs|config|resources|events}`, `/groups`, `/groups/new`, `/groups/:name`, `/groups/:name/edit`, `/monitor/{resources|watchdog|ports}`, `/events`, `/notifications`, `/autostart`, `/reminders`, `/reminders/new`, `/reminders/:id/edit`, `/settings/{general|credentials|ai|about}`.
   - 筛选, 排序, 展开项, 二次确认进查询串: `?q` `?state` `?group` `?view` `?tail` `?level` `?service` `?day` `?type` `?open` `?sort` `?port` `?edit` `?preset` `?confirm=<动作>&target=<名字>`. 输入框打字用 replace, 其余 push, 所以前进后退按 "一次选择" 走.
   - 不完整或旧的地址 (`/`, `/services/x`, `/ops`, `/resources`, `/nope`) 用 replace 改写成规范地址, 旧书签继续可用.
   - 唯一例外是 Ctrl/Cmd+K 命令面板: 它是跳转工具, 打开状态不是视图.
2. **数据层**: `web/src/data/store.ts` 是唯一的轮询循环. 视图用 `useResource(key, period)` 订阅键, 没人订阅的键不拉; 一个 `setTimeout` 排到最近一个到期的键; `document.hidden` 时停, 回到前台或窗口获得焦点立即刷新; 60s 无输入后放慢到 15s; 同一请求在途时不重复发. `web/src/data/sources.ts` 决定哪个请求喂哪个键: 以后换成一次 `/api/snapshot` 只改 `planFetch`. 变更全在 `web/src/data/actions.ts`: 调接口, toast, `invalidate` 受影响的键, 失败时 toast 并抛出, 让确认框 / 按钮也能显示.
3. **信息架构**: 侧栏 总览 / 服务 / 部署 (服务组) / 监控 (资源, 看护, 端口) / 事件与通知 (事件, 通知) / 本机 (自启动, 提醒, 设置). 顶栏放面包屑, 命令面板, 在线数, 铃铛 (与总览同一份 attention 清单), 主题.
   - 每件事一个家: 看护开关只在 `/monitor/watchdog`, 自启开关只在 `/autostart` (组表单保存时保留原值), 别处只显示状态并链接过去.
   - 总览标题, 侧栏徽章, 铃铛都读 `computeAttention` 一份结果; 看护徽章是其中 `svc:disabled` + `svc:circuit` 的服务数.
   - 服务卡片: 一个主动作 (启动或停止) + 打开 + 溢出菜单; 停止 / 终止 / 杀死 / 移除走 ConfirmDialog, 移除要输入服务名.
   - 服务端已有但从无界面的能力补上: 凭据代填 (`/settings/credentials`, 密钥只写不读), 提醒静音, 单个服务与服务组详情.
4. **组件**: 只用 HX-UI 2.x 的入口 (`@hx/ui/ui/*`, `@hx/ui/data`, `@hx/ui/theme`, `@hx/ui/interactions`), 图标用它依赖的 lucide-react, toast 用 sonner; 二者与 react 在 `vite.config.ts` 里 `dedupe`, 版本锁到 HX-UI 那份, 否则 file: 链接下会出现两份 React / 两个 toast store. 主色从近黑改为强调色 (`index.css` 覆盖 `--primary`), 强调色只提供 indigo / emerald / rose / amber.
5. **图标**: 一个服务的图标 404 记在 `名字@updatedAt` 上, 本页生命周期内不再请求; 改注册项后再试一次.
6. **体积**: 监控, 事件, 自启, 提醒, 设置, 表格视图按路由懒加载; 图表 (recharts) 只在资源相关页面加载.

## Consequences

- 构建产物从 10.6 MB 降到约 1.5 MB, 首屏 JS 从 884 KB (gzip 267 KB) 降到约 703 KB (gzip 218 KB); 图表单独一块 (gzip 123 KB), 只在资源页取.
- 稳态请求: 总览, 服务, 看护页每 3s 4 个接口 (服务, 组, 信息, 看护); 自启页加自启状态, 资源页加资源, 事件页加事件 (5s); 空闲后每 15s; 隐藏时为 0. 自启状态不再每页都拉.
- HX-UI 链接的 dist 比源码旧: 没有 `StatTile`, 由 `web/src/ui/Stat.tsx` 用 Card 组合代替; `Badge asChild` 会把 `false` 与子元素一起交给 Slot 而报错, 所以链接徽章写成 `<Link><Badge/></Link>`.
- `npm --prefix web run typecheck` 改为 `tsc --noEmit`: 2.x 发布 `.d.ts`, `skipLibCheck` 下不再有库源码的 54 条噪声, 过滤脚本删除.
- 每个文件不超过 500 行; 页面在 `web/src/pages/<区>/`, 共享组合在 `web/src/ui/`, 判据在 `web/src/domain/`.

## Alternatives considered

- **什么都不做, 只把导入改到 2.x 路径**: 改动最小, 能恢复构建. 否决: 视图状态仍不在地址里 (违背跨项目规则), 轮询与重复入口原样保留, "缺什么结构" 这一问没有回答.
- **引 react-router / TanStack Query**: 路由嵌套, 缓存去重, 聚焦刷新都是现成的. 否决: 面板只有十几条平级路径, `route.ts` 的纯函数能被单独断言; 轮询的需求 (一个计时器, 隐藏暂停, 空闲降速, 将来一个 snapshot 喂多个键) 在一个 120 行的 store 里比在通用缓存库的配置里更直白, 也不增加运行时依赖.
- **弹窗和确认框留在 state 里, 只把页面放进地址**: 前进后退不会多出 "关弹窗" 这一步. 否决: 规则要求每个视图可深链; 实际用法里 "把这个服务的日志 / 编辑页发给自己" 正是弹窗状态; 确认框用 replace 关闭, 不会在历史里堆积.
- **保留卡片上的全部按钮, 只调样式**: 一眼可见所有动作. 否决: 42 张卡片一屏只放得下两排, 且杀死与启动同级容易误点; 主动作 + 菜单 + 确认框让破坏性动作多一步, 正常动作不多.
- **把 HX-UI 的 dist 重建以拿到 StatTile**: 与源码一致. 否决: HX-UI 是共享资产, 本次不改它; 组合件可以在库更新后删掉.

## Verification

- `npm --prefix web run typecheck` 零错误, `vite build` 通过, `npm --prefix web run test:route` 全部通过.
- 本机 `vite preview` (代理到 36000 的真实面板, 只读浏览) 的无头 Chromium 截图: 十个顶层路由与服务详情的概览和日志标签, 亮暗各一套; 截图时记录控制台错误为零, 以及每页 6s 内的 `/api` 请求.
