# Agent Note: 定时资源监控 —— 内存与 CPU 的周期采样与曲线

Status: implemented

## Problem

用户原话 (2026-10-27):

> 「修复一下 hx-webx, 让他能定时监督内存, cpu占用, 然后ui使用 hx/ui」

动手前的实测状态 (本机 20 条托管记录, 8 个在跑):

```text
  ① 面板只看得到"在不在线", 看不到"吃了多少"
     health.ts 每 3s 探一次端口, 那只回答 TCP 通不通. 一个吃满 4GB 的服务
     与一个吃 80MB 的服务在面板上完全一样.
  ② 没有历史, 只有当下
     既使有人临时 ps 一下, 得到的也是一个瞬时数字. "什么时候开始涨的"
     这个问题决定了是"正常业务高峰"还是"内存泄漏", 而它需要曲线才回答得了.
  ③ 超阈值没人管
     看护只认"进程还在不在". 一个把机器拖到 OOM 的服务进程活着,
     看护会一直认为它很健康.
```

## Decision

新增两个服务端文件 + 一个前端页, 每层只管一件事:

```text
  server/src/resources.ts         采样 (/proc 直读) + 环形历史 + 阈值判定
  server/src/routes/resources.ts  HTTP 语义 (当前值 / 系统曲线 / 单服务曲线 / 手动采一轮 / 清空)
  web/src/components/ResourcesTab.tsx  资源页 (HX-UI 图表 + 统计格 + 数据表)
```

### 一、采样读 /proc, 不调 ps/top

容器以 `pid: host` 运行, `/proc` 直接就是宿主的进程表, 不需要 nsenter.
一次 `ps` 调用几十毫秒, 20 个服务各调一次就顶穿采样间隔; 读 `/proc/<pid>/stat`
与 `/proc/<pid>/status` 是微秒级.

字段选择都是刻意的:

| 指标 | 来源 | 为什么不换别的 |
| --- | --- | --- |
| 进程内存 | `/proc/<pid>/status` 的 `VmRSS` | `VmSize` 是虚拟地址空间, 会把 mmap 的保留区算进去, 数字大得没有意义 |
| 进程 CPU | `/proc/<pid>/stat` 的 `utime+stime` | 与上一次样本求差再除以墙钟间隔; 不额外等一秒采两次 |
| 系统内存 | `/proc/meminfo` 的 `MemTotal - MemAvailable` | 用 `MemFree` 会把页缓存算成"已用", 宿主永远显示 90%+ |
| 系统 CPU | `/proc/stat` 的 total/idle 差分 | `idle + iowait` 都算"没在算", 否则一块慢盘会让整机看起来满载 |

`stat` 的第二列是 `comm`, **可能含空格与括号**, 所以必须按最后一个 `)` 切开再数字段.
按空格切是这类解析最常见的错法, 错位的后果是 CPU 数字看起来完全随机.

### 二、CPU 用相邻样本差分, 第一个样本是 null 而不是 0

瞬时除以一个固定窗口需要多等一秒, 那把采样间隔本身变成观测窗口就没有成本.
代价是第一个样本没有 CPU 值 —— **必须显示成 "等一个样本" 而不是 0**:
0 会被读成人话"它很闲", 而事实是"还不知道".

### 三、采的是整棵进程树, 不是托管根 PID (实测最关键的一条)

第一版直接读 `runtime.json` 里那个 PID, 上线后 15 个服务**全部显示 0.6MB**——
看起来完全像一份正常采样, 但那是假的。实测查出来的原因:

```text
  runtime.json 记的 PID = nsenter 包装进程 (面板的启动通道)
    nsenter -t 1 -m -p -i -u -n -- setpriv --reuid=1000 ... -- <真正的服务>
    RSS 612 kB
    └── 真正的服务 (如 node /home/hx/.local/bin/hx-subpath-adapter.mjs)  RSS 69 MB
        └── bash scripts/dev.sh
            └── uv run uvicorn hx_email.app:app --reload                RSS 49 MB
```

所以 `collectProcessTree()` 沿 `/proc/<pid>/task/<pid>/children` 广度优先收整棵树,
内存与 CPU tick 都按树求和。实测同一个 hx-email 从 **1 个 PID / 0.6MB** 变成
**7 个 PID / 571MB**——相差三个数量级。

这条的教训是: **一个"看起来正常"的数字比一个报错的数字更危险**。
所以面板上额外显示进程数 (`根PID xN`), 让"这棵树到底展开了没有"肉眼可验;
`MAX_TREE_NODES = 200` 是防御失控的 fork 树, 正常服务只有个位数。

### 四、只监控面板托管且在跑的服务

判据与看护完全一致 (`run.state === 'running' && run.pid !== null && !run.daemonized`),
理由也是同一条: 手起的服务注册表里只有端口, 按端口反查既慢又会把别人的进程算进来;
守护化的服务没有可查的 PID, 它的资源属于"该服务的整棵树", 单采一个 PID 会给出误导性的小数字.
没采到的服务在面板上标 "未托管", 不显示 0 —— 0 和 "不知道" 是两件事.

### 五、历史是定长环形数组, 不写 JSONL

事件流是**按天保留的审计** (默认 30 天), 资源曲线是**最近一小时的画面**. 两者语义相反:
JSONL 承载曲线意味着 3s 一行, 一小时 1200 行, 而且需要另写保留策略.
环形数组 (1200 个样本 = 一小时) 内存与磁盘占用都可预期, 落盘每 5 分钟一次 (正常退出时再写一次, 见 .agents/notes/implemented/feature/2026-12-10-server-platform.md) 而不是每 tick 一次
—— 3s 频率下的写放大与收益完全不成比例.

### 六、阈值是常量, 不做成前端可调

沿用看护那条规矩 (见 `2026-10-04-ops-event-log-notify-supervisor.md` 的"看护的配置面刻意最小"):
阈值做成可调, "同一份判据只有一处"立刻失效 —— 前端调过的值要落盘、要同步、要在服务端重启后还在,
而它换来的能力只是"少写一次代码". 当前常量:

```text
  CPU_ALERT_PERCENT  90      (单核百分比, 多核可超过 100, 不归一)
  MEM_ALERT_BYTES    1536MB  (本机 64GB, 单服务超过 1.5GB 基本都不是正常业务)
  ALERT_COOLDOWN_MS  10min   (同服务同类型告警的最短间隔)
```

告警同时写进事件流 (`resource.cpu_high` / `resource.mem_high`), 与崩溃告警共用同一个察看面.
**不接看护**: 资源高不是崩溃, 把它接进看护会造出"因为内存高所以重启"这种没人要过的行为,
而且 3 次连"崩"的门槛对资源毫无意义.

### 六、前端图表必须先给 `recharts` 依赖

HX-UI 的 `HxLineChart / HxAreaChart / HxHxBarChart` 都 import `recharts`, 而 hx-webx 的
`web/package.json` 里**没有**它 —— 库把它声明在自己的 dependencies 里, 靠 hoisting 在
宿主的 node_modules 里能解析到, 但 `vite build` 会在解析时把它算成外部依赖,
容器构建 (`npm install` 全新装) 里根本没有它.
所以 `web/package.json` 显式加 `recharts@^3.10.1`, 与库的版本双向对齐.

## Alternatives considered

- **什么都不做, 用 `ps` 手动看** — 最省事. 否决: 用户的诉求是"定时监督",
  手动 ps 既没有历史也没有告警, 而"什么时候开始涨的"正是这个功能存在的理由.
- **复用 health.ts 的 3s 探活循环顺带采资源** — 少一个定时器. 否决:
  那个循环的判据是"端口通不通", 里面**刻意不做**任何重活 (它连 HTTP 探活都移出去了,
  见 watchdog.ts 文件头). 往里塞 /proc 读会把它变成第二个职责的循环,
  而它的节拍 (看护 5s / 健康 3s) 与资源采样注定不同步.
- **把资源曲线写进事件流 (`/api/ops/events`)** — 少一套接口. 否决:
  事件是给人读的审计流水, 每 3s 追加一行数值会把真正的动作埋掉.
  真实需求的形状也不同: 事件按天翻页, 曲线按时间窗口画折线.
- **用 `/proc/<pid>` 反查端口占用服务** — 覆盖手起的服务. 否决:
  按端口反查要 lsof/ss (容器里没有 ss), 而且一次采样就要一次进程扫,
  20 个服务就是 20 次全表扫; 收益只是让"手起的服务"也有数字, 而那正是本仓
  反复划清的边界 (看护也只管托管过的).
- **页面并进运维页做成一个 Tab 内的卡片** — 少一个侧栏项. 否决:
  运维页回答"过去出过什么事", 资源页回答"现在谁在吃资源". 混在一屏时,
  一次资源抖动会把事件列表顶下去, 而两边的时间尺度 (分钟级曲线 vs 天级流水) 完全不同.
- **阈值做成可配 (落盘 resources.json)** — 更像一个"监控平台". 否决: 见 Decision 六.
- **只读托管根 PID, 不展开进程树** — 一次 `readFileSync` 搞定, 也是第一版的写法. 否决:
  实测它把每个服务都报成 0.6MB (那是 nsenter 包装进程的体积), 而真正的服务在孙进程里。
  这个错误特别危险: 数字不报错、界面不空白, 只是**安静地错了三个数量级**。
  展开整棵树的代价是每个服务多读几个 `children` 文件, 仍然是微秒级。
- **告警接桌面通知 (走 Notifier)** — 用户能立刻被叫醒. 否决: 资源告警的自愈动作是
  "人去看一眼", 不是"机器去修". 桌面通知留给崩溃/熔断这类**必须立刻处理**的事件,
  否则一条被资源告警训练成"无视"的通知通道会让真正的崩溃通知也失效.

## Consequences

- 每 3s 每个在跑的服务读两个 /proc 文件, 系统级两个. 8 个服务约 18 次读, 微秒级,
  与健康检查同一个量级.
- `data/resources.json` 是新增的落盘文件, 定长 (1200 样本 + 200 条告警), 不随运行时长增长.
- 服务端重启后曲线**不会从零开始**: 落盘的样本会读回来, 所以"重启面板"这个动作
  不会把刚才那段历史抹掉.
- `HX_WEBX_RESOURCES=false` 关掉采样, 页面仍显示已落盘的历史.
- 前端首次引入 `recharts` (约 +39 个传递依赖). 收益是曲线走 HX-UI 的统一视觉,
  代价是页面包体变大 —— 曲线本来就是这类页面最重的一部分.

## Testing

```text
  ① 采样正确性   起一个吃 1.8GB 的 node 进程并登记为托管 running,
                 面板/接口应显示 memMB ~1900, 且 memRatio >= 1.
  ② 告警         同上, 超过 1536MB 阈值后:
                 /api/ops/resources 的 alerts 多一条 kind=mem,
                 事件流多一条 resource.mem_high.
  ③ CPU 差分     第一个样本 cpuPercent=null (面板显示"等一个样本"),
                 第二个样本起有值; 有负载的进程数字应随负载升降.
  ④ 立即采样     POST /api/ops/resources/tick 后 samples +1.
  ⑤ 清空历史     POST /api/ops/resources/reset 后 samples=0, 注册表与运行态不受影响.
```

实测 (2026-10-27, 本机):

```text
  sleeper (sleep 600)   memMB 6,  cpuPercent 0 (第二个样本起)
  hog     (1.8GB+满载)  memMB 1906, cpuPercent 83,
                        alerts [{"kind":"mem","value":1987514368,"threshold":1610612736}],
                        events ["resource.mem_high hog 常驻内存 1895MB, 超过告警阈值 1536MB"]
```
