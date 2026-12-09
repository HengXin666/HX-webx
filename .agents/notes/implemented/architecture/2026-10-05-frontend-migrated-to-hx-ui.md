# Agent Note: HX-WebX 前端迁移到 HX-UI

Status: implemented

## Problem

用户（2026-10-05）: 「前端给我拿 hx/ui 进行重构」。

原先 HX-WebX 前端是一份**自带的 2868 行手写 CSS**（`web/src/styles.css`），配
自定义 class（`btn` / `card` / `badge` / `tab` / `modal` / `reminder-*` …）。
同仓的 gh-pool、ps-pool 早已改用自维护组件库 `@hx/ui`，于是三个本机面板
**看起来不是一个项目**：按钮圆角、卡片边框、徽章配色各不相同，且每次改一处样式
都要在几百行 CSS 里翻。

迁移不是"换个好看"，是**把视觉判据收敛到一处**。

## Decision

前端迁到 `@hx/ui`（React 19 + Tailwind 4），删除手写 CSS。连带四处必须一起动：

1. **依赖与构建**（`web/package.json` / `vite.config.ts` / `tsconfig.json`）
   - 加 `@hx/ui: file:../../../HXLoLis/components/HX-UI`（与 gh-pool / ps-pool 同一份共享资产）、
     React 18→19、`@tailwindcss/vite` v4、`@iconify/tailwind4`。
   - `tsconfig` 加 `paths` 把 react 类型锁到本项目那一份 —— 与 gh-pool(2026-09-27)、
     ps-pool(2026-09-29) **同一个坑的第三次**：`@hx/ui` 的 `types` 指向原始 `.tsx` 源码,
     tsc 会钻进库内部, 库内 `import "react"` 解析到它自己那份 `@types/react`，
     与本项目那份是互不相关的类型, 于是报一堆 TS2322。
2. **样式入口**（`web/src/index.css`，新增）
   - `@import '@hx/ui/styles.css'` + `@plugin '@iconify/tailwind4'` +
     `@source` 指到库源码与本项目。
     **这三行缺一不可**：Tailwind v4 的自动探测不跟进 `file:` 链接的包,
     少了 `@source` 库组件里的类（`bg-card` / `border-border` …）**一个都不会生成**,
     症状是"像没 CSS 的页面"但控制台零报错。
   - **`@source` 的路径基准是本文件所在目录, 不是仓库根**（2026-10-27 实测）。
     写 `../../../HXLoLis/components/HX-UI/src` 会解析到 `/home/hx/Loli/code/AI`,
     那里没有 HXLoLis, 于是**库的类名一个都不生成**; 正确的是四层
     `../../../../HXLoLis/components/HX-UI/src`。
     与 `web/package.json` 的 `file:../../../...`、`web/tsconfig.json` 的 `paths`
     是**同一份相对路径**, 但那两处以 `web/` 为基准（所以少一层就是对的）——
     只有 CSS 这一处要四层, 这是它最容易抄错的地方。
     失败形态是**静默的**: 构建成功、控制台零报错, 但 `StateDot` 的 `sr-only` 不生效,
     于是读屏文本被渲染成可见文字, 把服务卡片撑成竖排（实拍发现）。
   - 图标必须逐个 `@source inline` 登记 —— 图标名写在数据字符串或库默认值里时扫不到,
     少了就是**空位且不报错**。
3. **外壳**（`web/src/components/Shell.tsx`，新增；`PanelTabs.tsx` 删除）
   - 横向 Tab 栏 → 侧栏（`AppFrame` + `SidebarNavItemButton`）,与 gh-pool/ps-pool 同构。
     原 Tab 已到 6 个,窄屏下会挤成两行,且平铺看不出"哪些是看服务、哪些是看运维"。
   - `PanelTab` 类型从 `PanelTabs.tsx` 迁到 `types.ts`（它仍是 App 与 Shell 的共享契约）。
   - **补回两处被丢的信息**: 顶部 Header 原有的「运行时长」与「开机自启组数」
     移到侧栏底部 —— 重构时这类"只是搬位置"的信息最容易整块消失。
4. **门禁**（`web/scripts/typecheck.mjs`，新增）
   - `npm run typecheck` 改为跑它: 它**只对本项目代码判定成败**, 把来自
     `HXLoLis/components/HX-UI` 的行剔掉后仍有错误才退出非零。
   - 为什么必须过滤: 库源码按本项目的 `strict` + `noUnusedLocals` 复检会稳定产出
     54 条"库自己都不认为是错的"错误。54 条噪声里夹 1 条真错**没人看得见** ——
     那才是最危险的。
   - 过滤只认**带错误码的行**（`error TSxxxx`）: tsc 的消息会折行, 续行不带路径也不带
     错误码, 按"不含库路径"过滤会把续行误判成本项目的错误（实测虚报 2 条, 白查一轮）。
   - `npm run build` 改为**纯 `vite build`**: 原先 `tsc -b && vite build`, 而 `tsc -b`
     会被上面那 54 条挡死, 让"构建坏了"这个假象成立。类型检查独立成门禁。

## Current entry points

- 现在链接的是 HX-UI 2.x 的发布产物: 从 `@hx/ui/ui/*`, `@hx/ui/data`, `@hx/ui/theme`, `@hx/ui/interactions` 引入,
  样式是 `web/src/index.css` 里 `@import 'tailwindcss'` + `@import '@hx/ui/tailwind.css'` (它自带指向 dist 的 `@source`),
  不再需要四层相对路径的 `@source` 与逐个登记的 iconify 图标; 图标改用 HX-UI 依赖的 lucide-react.
- 2.x 自带 `.d.ts`, `npm --prefix web run typecheck` 改为 `tsc --noEmit`, 下文的过滤脚本已删除;
  `tsconfig.json` 仍把 react 类型锁到本项目一份.
- react / react-dom / sonner / lucide-react 在 `vite.config.ts` 里 `dedupe`, 后两者版本锁到 HX-UI 那份.
- 信息架构与组件用法见 `2026-12-10-web-platform-ia-and-data-layer.md`.

## Consequences

- 面板视觉与 gh-pool / ps-pool 同源; 改样式不必再翻几百行 CSS。
- `web/src/styles.css`（2868 行）**已删除**（2026-10-27）。迁移期它曾被 `index.css`
  `@import` 兜底（未迁完的组件仍用旧 class, 去掉会裸奔）; 全部组件迁完之后
  用逐 class 扫描确认 `styles.css` 里定义的 349 个 class **零引用**才删,
  删后 `typecheck` 与 `vite build` 仍为 0 退出码, 七个页面截图逐页核对无裸奔。
- 语义色一律走 token (`text-success-fg` / `bg-warning/10` / `border-destructive/45`),
  不写 `amber-* emerald-* violet-*` 这类调色盘色 —— 换肤时它们不跟着变,
  这是库的 `--color-success` / `--color-warning` / `--color-danger` 桥接存在的理由。
- 54 条库告警仍在 `npx tsc` 原始输出里, 这是**共享资产侧的既有状况**
  （gh-pool 同样一批）, 正解是库发布编译产物（dist + .d.ts）;
  不该为一个消费方改库。
- Docker 构建需要两处改动（见下），因为 `@hx/ui` 在**构建上下文之外**。

## Alternatives considered

- **什么都不做, 保持手写 CSS**: 零风险。否决: 用户明确要求重构; 且三个面板视觉漂移
  会持续放大, 每加一个 Tab 都要再抄一遍 `tab` / `tab-active` 那套 class 名。
- **只把 class 名换成 Tailwind 工具类, 不引 HX-UI**: 改动更小、无需动依赖与 Docker。
  否决: 那样只是"手写 CSS 变成了手写工具类", 组件（Dialog/DataTable/Toast）的
  行为与可访问性仍要自己实现一遍; 且与另两个面板依旧不同源 —— 用户要的正是同一套。
- **把 HX-UI 复制进本仓再用**: 能绕开"构建上下文之外"的全部麻烦。否决:
  它是 gh-pool / ps-pool 共用的**共享资产**, 复制一份进来会让三处各自漂移;
  Docker 那点麻烦应该用构建配置解决, 而不是让资产分叉。
- **在 Dockerfile 里把库 `COPY` 成另一层再 `npm ci`**: 试过, 不成立 ——
  lock 里 `node_modules/@hx/ui` 那条 link 的 `resolved` 与 npm 的解析基准差一层,
  `npm ci` 与 `npm install` 都会崩在 arborist 的
  `Cannot read properties of undefined (reading 'extraneous')`。
  外科修 `resolved` 同样崩。最终在容器内删 lock 再 `npm install`（见 docker-compose 注释）。
- **不改 `build` 脚本, 保留 `tsc -b && vite build`**: 少改一处。否决:
  那 54 条会让 `npm run build` 永久失败, 而 `vite build` 单独跑是好的 ——
  于是每个人都得记住"要用另一个命令", 且 CI 一跑就红。把语义分开才诚实。
- **保留 `styles.css` 作为"历史遗留的兜底"** (迁移完成后不删): 少一次验证。否决:
  留着它, 下一个改动会继续往里加 class, 于是"视觉判据收敛到一处"这件事静默失效,
  而没有任何门禁会发现。删之前先扫引用, 删之后跑构建与逐页截图 —— 那两步比留着便宜。
- **图表页自己写 SVG 折线, 不引 `recharts`**: 少一个重依赖 (它带 39 个传递包)。
  否决: HX-UI 的 `HxLineChart / HxAreaChart` 已经解决了这类页面最容易做错的三件事
  (响应式容器、统一提示面板、增量动画), 自己写等于把这三件重做一遍,
  而且视觉会与另两个面板的图表再次分叉 —— 这正是 2026-10-05 那次迁移要消灭的问题。

## Verification

- `node web/scripts/typecheck.mjs` → `本项目零错误（忽略了 54 条来自 @hx/ui 库源码的告警）`，exit 0。
- `vite build` → exit 0；从产物 CSS 逐个 grep 验证过的工具类与图标都已生成
  （含 `max-w-[min(...)]` 这类任意值）。
- 图标名用 `@iconify-json/solar/icons.json` **逐个核对存在性**:
  首轮登记有 5 个拼错（`magnifer-linear` / `external-link-linear` / `terminal-square-linear` /
  `bell-bing-linear` / `volume-mute-linear`）, 构建时 Warning 暴露, 已改为
  `minimalistic-magnifer-line-duotone` / `square-arrow-right-up-linear` / `file-terminal-linear` /
  `bell-ring-linear` / `volume-cross-linear`。
- 端到端（headless chromium）: 侧栏 6 项导航正常, 免登录状态显示「本机（免登录）」,
  无登录框, 切页正常。
