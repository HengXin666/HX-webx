# Agent Note: 已停止的服务不再被高频探活

Status: implemented

## Problem

用户 2026-10-11 原话:

> 「hx-webx 这个服务是傻逼吗？为什么那些停止了的服务, 他还会一直在后台在那里 ping 那个服务啊,
> 服务都已经停止了。你 ping 有屁用啊, 它包失败。」

实测确认这不是错觉。修复前对 19 个注册服务采样:

```
jungle-api        state=stopped   failCount=14390
gh-registrar-api  state=unmanaged failCount=14387
pspool-api        state=stopped   failCount=14382
# 32 秒后再采: 14390 -> 14406 (+16)
# 停止态服务累计 failCount 合计 12.9 万
```

根因是**依赖缺失**, 不是一个漏写的 `if`。`HealthMonitor` 在 `index.ts` 里构造时
根本不持有 `RuntimeStore`, 它在物理上无法知道某个服务已经停止。于是三条调用链
只能无差别地探到底:

1. `web/src/hooks/useServices.ts` 每 3s 轮询 -> `GET /api/services` -> `health.checkMany(registry.list())`
2. `GET /api/groups` 在同一周期内再探一轮(成员)
3. `index.ts` 的 15s 兜底清扫再探一轮

同一份文件里还有第二个缺陷放大了它: `health.ts` 的冷却判据写成
`now - lastCheckedAt < CHECK_COOLDOWN_MS && this.inFlight.has(name)`。
回环连接被拒是**毫秒级**返回, `inFlight` 几乎总是空的 —— 于是那个 `&&`
让 3s 冷却**永不生效**, 每个到达的请求都发起一次全新探测(实测 10 秒内 20 次列表请求 = 24 次探测)。

两层代价, 第二层比第一层重:

1. **纯浪费**。这份探测结果对看护判定**毫无贡献** —— `watchdog.ts` 的注释自己写着
   「不做 HTTP 探活, 也不用健康检查结果」, 判活只认 PID。付了探测预算, 数据却不参与任何决策。
2. **污染了信号**。`failCount` 的契约(见 `types.ts` 与 `docs/AI-INTEGRATION.md`)是
   「**连续**健康检查失败次数」, 实际变成了「这个面板被打开了多久」。面板上 13 个服务
   永远挂着「失败×14400」, 用户无法区分「刚坏 3 次」与「躺了 10 小时」。

## Decision

探测频率**按运行态**决定, 判据由装配处注入唯一一份(`index.ts` 的 `setProbePolicy`),
读的是托管记录(`runtime.json`), 与 `buildRunView` 同源:

| 运行态 | 探测间隔 | 失败计入 failCount |
| --- | --- | --- |
| 无托管记录(用户在终端手起的) | 3s | 是 |
| `running` / `daemonized` | 3s | 是 |
| `stopped` / `failed` | **60s** | **否** |

四个关键取舍:

1. **`stopped` 仍要低频探, 不能完全不探**。服务可能被用户在面板外重新拉起,
   完全不探会让它永远显示离线。60s 的发现延迟可接受, 因为常规路径是用户点「启动」——
   那条路径走 `check()` 单发复核, 立即刷新。
2. **「已停止」不等于「探测失败」**。这是 `ProbePolicy` 把 `intervalMs` 与 `countFailures`
   分成两个字段而不是合成一个布尔的原因。混在一起就是那串 1.4 万的假失败数。
3. **保留「无托管记录也要探」这一支**。它是面板「在线(非托管)」状态的**唯一**来源
   (如 `genspark-console` 就是用户自己起的)。漏掉这一支会让手起的服务永远显示离线。
4. **修冷却判据时不能删 `inFlight`**。单飞合并本身是对的(防同一服务并发重复建连),
   错的只是那个多余的 `&&`。`check()` 保持「总是真探测」供动作后复核使用,
   `checkMany()` 走带策略的 `checkThrottled()`。

## Consequences

- 停止态服务的 `failCount` 稳定为 0, 不再增长。实测: 修复后 T1/T2 间隔 45s,
  10 个 stopped/failed 服务的 `failCount` 全部为 0 且不变。
- 探测负载从「O(服务数 × 标签页数 × 每 3s)」降到「只有真正在跑的服务参与 3s 轮询」。
  19 个服务里 10 个是 stopped/failed, 即**过半**的探测被消除。
- `HealthMonitor` 多了一个注入点。它仍然不知道「托管记录」是什么 —— 这是刻意的:
  让 health 自己读 runtime 会在两处产生「什么算已停止」的判据。
- 冷却真正生效后, 面板上「刚点完启动立刻变绿」的即时感仍由 `check()` 单发路径保证,
  不依赖 `checkMany`。
- 未做(留给后续): `failCount` 的语义仍是「自启动以来累计」而非「连续」, 名字与文档待收敛;
  探测失败未分类(`ECONNREFUSED` / 超时 / 5xx 全归 `false`); 探测结果仍未参与看护判定
  (接入前必须先解决 `hx-email` 这类 `healthPath: '/'` 返回 502 会误杀的问题)。

## Alternatives considered

- **什么都不做, 只在面板上把停止态的数字藏起来**: 最强理由是零后端风险、改一行前端。
  否决: 用户骂的是「还在 ping」这个**行为**, 不是「数字难看」。探测流量与连接开销照旧,
  而且 `failCount` 继续被污染, 任何未来的消费者(告警/健康判定)都会踩到同一份脏数据。
- **在 `checkMany` 的调用点过滤(`registry.list().filter(shouldProbe)`)**: 改动最小。
  否决: 有三个调用点(`api.ts` / `groups.ts` / `index.ts`), 过滤逻辑写三遍必然漂移 ——
  正是本仓「同一事实两处判据」的血泪形态。把策略收敛到 `HealthMonitor` 内部一处。
- **停止后完全不探测**: 省得最彻底。
  否决: 服务可能被用户在面板外重新拉起, 完全不探会让它永远显示离线,
  而面板没有任何「重新检测」按钮兜底。60s 低频是省流量与不丢状态之间的正确折中。
- **把探测结果接进看护判定, 让「进程活着但端口不通」也能自愈**: 功能上更有价值。
  否决(本次): 会引入误杀风险 —— `hx-email` / `hx-pxy` 的 `healthPath` 都是 `/`,
  而它们的 `/` 返回 502, 直接接入会把「根路径不是健康端点」判成「服务坏了」并反复重启。
  必须先修 `healthPath` 语义, 属于独立决策。
- **删掉 `inFlight` 单飞合并, 只留冷却**: 看起来更简单。
  否决: `inFlight` 防的是「多个并发请求对同一个已挂服务重复建连」, 是真实需求。
  错的只是冷却判据里那个多余的 `&&`, 修判据而不是拆机制。

## Testing

`npm run typecheck`(server + web) 与 `npm run build` 通过。容器重建(`docker compose up -d --build`)后实测:

1. `docker exec hx-webx grep -c setProbePolicy /app/server/dist/health.js` -> `1`(新代码确已进镜像);
2. 采样 `GET /api/services`, 10 个 stopped/failed 服务的 `failCount` 全为 **0**;
3. 间隔 45s 二次采样, 同样的服务 `failCount` **仍为 0**(修复前 32s 涨 16);
4. 在跑的服务(`hx-browser` / `hxcp` / `hx-pxy` / `gh-pool-api` / `gh-pool-web` / `gmail-login-*` / `hx-email`)
   `online=true` 且 `failCount=0`, 未被降频策略误伤。

回归点: 「无托管记录」的服务(如 `genspark-console`)仍按 3s 探测并正确显示 `online=true`,
验证第 3 条取舍没有被写反。