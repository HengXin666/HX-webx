# Agent Note: 资源页的两个性能问题与网络流量监控

Status: implemented

## Problem

用户原话 (2026-10-28):

> 「resources 这个页面有没有优化方案？我进去后 cpu 直接 80% 了，本身就占用内存，
>  另外你不能监控到他们的上下行流量？」

三个独立的问题, 每一个都实测过:

```text
  ① 一进页面 CPU 80%     浏览器主线程占用 99.3%, 6 秒内发出 508 次 API 请求
  ② 页面本身占内存        15 秒内 JS heap 涨 40MB
  ③ 看不到流量            只有内存与 CPU, 没有任何入/出方向的字节数
```

## Decision

### 一、CPU 80% 是渲染循环, 不是数据量大

用 CDP 的 `Performance.getMetrics` 在页面空闲 15s 期间取差分:

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| 主线程占用 | 99.3% | 1.0% |
| 其中 script | 86.2% | 0.7% |
| /api/ops/resources 请求数 (6s) | **508** | 2 |
| JS heap 增长 (15s) | 40 MB | 8 MB |

根因是**自激循环**, 三道环节缺一不可:

```text
  ResourcesPage 把 onRefresh 写成内联箭头函数
    -> 每次渲染都是新函数标识
      -> ResourcesTab 的 useEffect(..., [onRefresh, intervalMs]) 每次都重新订阅
        -> effect 里同步调用 setLoading(true)
          -> setState 触发渲染 -> 回到第一行
```

修法也是三处, 每处对应一环:

1. **回调稳定引用**: `ResourcesPage` 用 `useCallback` 包住 `refresh` /
   `handleReset` / `handleSelect`。
2. **轮询不碰 loading**: `onRefresh` 只取数; 置 loading 的语义拆成 `onRetry`
   (只在"重试"这类显式动作里用)。`setLoading` 是循环的燃料 —— 只稳引用不拆这个,
   循环照旧 (渲染不再产生新 effect, 但 effect 自身第一轮就把状态改了)。
3. **页面不可见时停轮询**: `document.visibilityState` 判据。切走的标签页继续
   每 3s 拉一份 24KB 的曲线纯属浪费, 而且那些请求会把 DevTools 的 Network 面板刷满。

验收判据: 打开页面稳定后**每秒请求数 ≈ 1/3**, 主线程占用 < 5%。

### 二、流量只能从 ss 拿, /proc/net/dev 是错的

第一个想到的数据源是 `/proc/<pid>/net/dev`, 但它**按网络命名空间统计**:
容器里 15 个服务共享一个 netns, 于是每个服务读到的都是同一份整机流量 ——
15 行一模一样的数字, 看起来像采样成功了。实测确认过: `/proc/1/net/dev` 与任意
服务的读数完全相同。

可用的数据源只有 `ss -tin`:

```text
  ss -tinp 的每个 socket 带 bytes_sent / bytes_received 与 pid=
  容器以 pid: host 运行, 所以 ss 给出的 pid 直接是宿主 pid,
  能与 runtime.json 里记的 PID 对上 (ss -p 需要 CAP_SYS_PTRACE 读 /proc,
  容器是 privileged, 实测可用)
```

实测开销: `ss -tinp` **17.5ms**, `ss -tin` 7.1ms (差在 pid 解析)。3s 采样间隔下
这是 0.6% 的时间占比, 可接受。一次调用覆盖全部服务, 不是每个服务跑一次
(17ms x 15 = 255ms 才是不可接受的)。

四条实现约束:

1. **按整棵进程树累加**, 不只查根 PID —— 连接开在真正的服务进程上, 根只是 nsenter。
2. **只做 TCP**: `ss -uin` 不带字节计数器 (UDP 无连接, 内核不按 socket 记账),
   强行做只能拿到包数, 而包数回答不了"谁在占带宽"。面板明确标注"仅 TCP"。
3. **累计值求差得速率, 负差值记 0**: socket 关闭时累计值会回退 (少了一条连接的历史),
   不夹到 0 就会在面板上出现负带宽。
4. **首个样本是 null 不是 0**: 与 CPU 同一条规矩 —— 0 会被读成"没流量"。

拿不到 ss 时 (`available=false`) 面板显示"流量不可用"并给出原因,
**不显示一排 0**。所以 Dockerfile 补了 `iproute2`。

### 三、流量的单位分两套, 是刻意的

- `ResourceRow.rxBps / txBps` = **字节/秒** (表格要精确值);
- 曲线点的 `rxKBs / txKBs` = **KB/秒** (画图时把量程压到几十~几千, Y 轴才有刻度感)。

两套单位并存容易混, 所以在 `resourceTypes.ts` 的文件头显式写明。
统一成一套的代价是: 要么表格显示 `1048576 B/s` 这种没法读的数字,
要么曲线用 MB/s 时大部分点都是 0.00。

### 四、流量曲线必须与 CPU/内存分开画

同一张图上 CPU 是 0-100, 流量是 0-几十万 (字节), 或者 0-几千 (KB)。
量纲差三个数量级时, 落在后面的那条线会被压成贴底的直线 ——
那不是"它很稳", 只是"它数量级小"。所以系统曲线区是上下两张图
(CPU+内存 % 一张, 上下行 KB/s 一张), 单服务曲线区是三张。

## Alternatives considered

- **给图表加节流/降采样, 减少渲染量** — 最直觉的优化方向。否决: 实测证明瓶颈
  不是渲染量 (LayoutDuration 只占 0.3%, RecalcStyle 0.9%), 而是**请求次数**。
  降采样会让主线程占用从 99.3% 降到 95%, 治不了根因。
- **把轮询间隔从 3s 放宽到 10s** — 一行改动。否决: 508 次/6s 说明请求根本不是
  定时器发出的, 而是渲染循环打出来的 —— 改间隔对循环无效 (间隔改了, 循环照跑)。
- **保留 setLoading 在轮询里, 只修 useCallback** — 少改一处。否决: 见 Decision 一,
  两处都要改; 实测只修引用后循环仍在 (只是频率变了)。
- **流量用 /proc/<pid>/net/dev** — 一次读文件, 零外部依赖。否决: 实测它按 netns
  统计, 容器里 15 个服务读到同一份整机数字 —— 这类"看起来正常但完全错"的数据
  比报错更危险 (同 2026-10-27 采到 nsenter 包装进程那次的教训)。
- **流量按端口反查进程 (lsof -i)** — 不依赖 iproute2。否决: 只有 LISTEN 状态的
  端口能反查到, 已建立连接的流量归属仍要 ss; 而且一次采样要做 N 次 lsof。
- **流量做成 UDP + TCP 全覆盖** — 听起来更完整。否决: UDP 没有按 socket 的字节
  计数器, 只能给包数; 给一个回答不了"谁占带宽"的数字, 不如明确标注"仅 TCP"。
- **流量单位统一成字节/秒** — 少一套换算。否决: 见 Decision 三。
- **图表用 recharts 的 ComposedChart 双 Y 轴, 一张图放下 CPU 与流量** — 更紧凑。
  否决: 双 Y 轴图的左右轴各自缩放, 读者会下意识比较两条线的高度, 而它们不可比;
  两张独立图没有这个歧义。

## Consequences

- 页面空闲时主线程占用 1.0%, 每秒 1/3 次请求 (3s 间隔)。
- 服务端每 3s 多一次 `ss` 子进程调用 (17.5ms), 占采样间隔的 0.6%。
- 镜像多一个 `iproute2` 包 (约 1MB)。
- 流量只覆盖 TCP; UDP 流量 (DNS / QUIC / 部分游戏) 不在统计内, 面板已标注。
- 系统级流量是**被监控服务之和**, 不是整机流量: 容器里不在注册表的进程
  (mihomo / ssh 隧道) 不计入。面板回答的是"我托管的东西占了多少"。
- `sampleCount()` 取代了"构造 1200 元素数组只为取 length"的写法。

## Testing

```text
  ① 循环消失   打开 /resources, 稳定 15s 内 /api/ops/resources 请求数 = 5 (3s 间隔)
                主线程 TaskDuration 占比 < 5%, ScriptDuration 占比 < 2%
  ② 流量数值   hx-email / gh-pool-web 等有连接的服务的 rx/tx 非 0 且随负载变化
                没有连接的服务显示 0 B/s 而不是 null (它确实没流量)
  ③ 首样本    重启服务端后第一个样本 rxBps/txBps = null (面板显示 "—")
  ④ 降级       移除 iproute2 后 trafficAvailable=false, 面板显示
                "流量统计不可用" 而不是一排 0; 内存与 CPU 正常
  ⑤ 负差值     断开一条长连接, 速率不应出现负数
```

实测 (2026-10-28, 本机 15 个托管服务):

```text
  修复前  6s / 508 请求, 主线程 99.3%, heap +40MB/15s
  修复后  15s / 5 请求,  主线程 1.0%,  heap +8MB/15s
  再验   20s / 7 请求,  主线程 0.8%,  heap +5.4MB/20s, 控制台零 error
```

流量端到端实测 (对一个被监控服务连打 22138 次请求共 8s):

```text
  gh-pool-web   rx 1912.7 KB/s   tx 1912.2 KB/s   conn 2
  系统汇总      rx 1913   KB/s   tx 1912   KB/s
```

### 五、一个跨版本字段缺失导致 NaN 变 null 的坑 (上线后才发现)

第一版加完流量字段后, 单服务面板显示"峰值下行 —", 但该服务明明有 2966 KB/s 的样本。

根因是 `resources.json` **跨版本复用**: 旧样本里没有 `rxBps` 字段, 于是
`sample.rxBps !== null` 对 `undefined` 求值为 `true`, 走进
`Math.max(0, undefined)` = `NaN`, 而 `NaN` 经 `JSON.stringify` 变成 `null` ——
最终表现为"有数据但峰值是 —", 全程零报错。

两处都要修, 缺一不可:

1. 判断一律用 `!=` / `== null` (同时覆盖 `undefined` 与 `null`), 不用 `!==`;
2. `FILE_VERSION` 从 1 提到 2 —— 加字段就必须升版本, 让旧样本在加载时被丢弃重建,
   而不是带着缺失字段流进计算. 版本不符时 `load()` 会打印一行警告并重建.

这条与 2026-10-27 那次"采到 nsenter 包装进程"是同一类教训:
**不报错的错数比报错更危险**. 所以峰值类的派生值必须在有真实数据时肉眼核对一次。
