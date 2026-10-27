# Agent Note: 启动必须互斥, 停止/杀死必须验尸后才改状态

Status: implemented

## Problem

用户 2026-10-11 报「gh-pool-api 为什么一直崩溃」。排查结果: **服务本身从来没坏过**,
是面板与看护抢跑制造了一个自伤循环。铁证链(面板事件台账 + 服务日志):

```
/data/ops/events-2026-10-11.jsonl
  id=51  面板启动        pid=376656
  id=52  看护自动重启    pid=376656     <- 同一秒, 抢跑
  id=54  异常退出, 2000ms 后自动重启(60s 内第 2 次)
  id=55  60s 内连崩 3 次, 已熔断 30s
  id=57  熔断冷却结束, 重新拉起
  id=58  又崩(第 2 次)
  id=59  连续第 2 次熔断 -> id=60 看护已自动停用(需人工处理)
  id=91  已被强制杀死(SIGKILL), 并已移除注册   <- 它从注册表消失的直接原因

var/logs/gh-pool-api.log:603476-603489
  Started server process [376654] / Uvicorn running on 127.0.0.1:28400
  Started server process [376677]
  ERROR: [Errno 98] bind on ('127.0.0.1', 28400): address already in use
```

机制: 两个实例抢同一端口, 后到的 EADDRINUSE 秒退。而看护按 **PID 判活**,
被跟踪的那个进程组已经退出, 于是每次重试都必然 EADDRINUSE -> 被记成崩溃。
**一次端口竞争 = 6 次崩溃记账 = 两次熔断 = 看护永久停用**。

代码侧有三处独立缺口, 缺一条都构不成这个循环:

1. **start() 没有并发互斥**。它只有一道「端口闸门」(findProcessOnPort),
   但抢跑时第一个实例**还没 bind 完**, 端口是空的 —— 两个调用方都能通过。
2. **看护的重启复核只挂在 delayMs > 0 分支里**。而 delayMs 为 0 是常态
   (窗口内第 1 次崩溃 = 立即重启, fromBoot / afterCircuit 也是 0)。
   于是从 handle() 开头读 view 到真正 spawn 之间没有任何原子性。
3. **stop() / killByPort() 靠「我发出了信号」就断言「已经停了」**。
   killProcess 发完信号即返回, 且把 ESRCH(进程已不存在)也当成功 ——
   它只证明信号被递送, 不证明进程已退出。stop() 更是完全不看 terminateGroup 的 ok。

第 3 条派生两个更贵的事故: 面板显示「已停止」但进程仍占端口(下次启动必 EADDRINUSE);
以及 releaseRun() 写的 stopRequested: true 是 supervisor 的硬闸门 ——
进程还活着, 看护却**永久不再看护它**, 端口被一个幽灵占着, 两边都不管。

## Decision

四条修改, 每一条都对应上面一个缺口:

1. **ServiceControl.start() 加进程内单实例闸门**(starting: Set<string>) ——
   同一服务同一时刻只允许一次启动在飞, 真正的逻辑挪进 startImpl()。
   这是**进程内**互斥, 覆盖「面板 + 看护」这对同进程调用方; 跨进程由服务自己的守卫负责
   (gh-pool 侧已加 flock + 健康探测 + no-op exit 0, 见
   `2026-10-11-ghpool-api-launcher-single-instance-guard.md`)。
2. **看护重启前的复核提到所有路径**, 不再只挂在 delayMs > 0 里。
3. **stop() 只在 result.ok 为真时写 stopped**, 否则写 failed 并如实回传。
4. **killByPort() 发信号后验尸**(SIGKILL 等 150ms / SIGTERM 等 400ms, 再 isProcessAlive 复核)。
   有幸存者时如实回报、**不动托管记录**(保持 running, 看护仍在看护它)。

配套的两处小修, 都是同一个「别把两件事混进一条 patch」的主题:

- **看护重启失败时不再抹 stopRequested**。start() 的就绪窗口有 8s, 用户在这 8s 内
  点「停止」, stop() 写入的 stopRequested: true 会被那条 patch 覆盖, 下一轮 evaluate
  不再被挡住 -> 手点停止变成打地鼠。该 patch 只需要刷新 exitAt(让去重闸门放行)。
  这与 supervisor.ts 第 2 条边界「用户停的绝不重启」直接冲突。
- **「端口上没进程」分支不再设 stopRequested**。用户点一次「杀死」(一个进程都没找到),
  不该等价于「用户要这个服务停着」—— 那会让看护永久失效。只对账 state: stopped。

另外把抢跑的 409 与真崩溃区分开: 看护 restart() 的 catch 里,
ServiceError(409) 直接 return —— 那是「另一次启动正在飞」, 不是崩溃。
否则一边修抢跑、一边又把它改判成 failed, 等于从另一头把循环接回来。

## Consequences

- 面板「启动」与看护「重启」不再可能起两个实例。
- 用户点「停止」后, 面板状态与实际进程一致; 杀不干净时如实显示 failed 而不是假装 stopped。
- 用户意图(stopRequested)不再被看护的失败路径覆盖, 「停止」不会被自动拉回。
- **killByPort 多了 150~400ms 延迟**(验尸等待)。这是刻意的: 谎报 stopped 的代价
  (幽灵占用端口 + 看护永久闭嘴)远高于几百毫秒。
- killByPort 现在自己校验 killEnabled, 与 stop() 对称。此前只有路由层校验,
  任何绕过路由的新调用方(CLI / AI)都能在禁用状态下杀进程。
- 未做(留给后续): RunState 仍只有 running/stopped/failed 三态, 没有 stopping/未知态,
  所以「信号已发但结果未定」只能靠这 150~400ms 窗口二选一;
  watchdog 失败 patch 仍只清 pid 不清 pgid(陈旧 pgid 有被内核回收后误伤他人进程组的风险)。

## Alternatives considered

- **什么都不做, 只给 gh-pool 的 run-api.sh 加单实例守卫**: 该守卫确实已落地且实测有效
  (4 并发 -> 3 个 no-op + 1 个赢家)。最强理由是它修在服务侧、不动面板, 风险最低。
  否决作为**唯一**修法: 守卫只把后果从「6 次崩溃记账 -> 看护永久停用」降级为「无害 no-op」,
  双实例本身在极端并发下仍会短暂出现, 且面板会把那次 no-op 记成 daemonized(pid=null)。
  抢跑的**根因在面板**(start() 无互斥), 必须两边都修。
- **只用 starting 闸门, 不动看护的复核**: 改动更小。
  否决: starting 只挡「两次 start() 重叠」, 挡不住「看护基于**陈旧 view** 发起的重启」——
  那个窗口里前一次 start() 早已返回, 集合是空的, 但端口已被占。两个缺口必须都堵。
- **killByPort 验尸失败时也写 stopped, 只把 warning 放进 message**: 界面看起来更干净。
  否决: 那正是本次要消灭的谎报。进程还活着却写 stopped, 会让 start() 的 isAlive
  闸门放行 -> 下次启动必 EADDRINUSE, 把问题从「看得见」推到「下次才炸」。
- **给 RunState 加一个 stopping 态来表达「信号已发、结果未定」**: 语义上最正确,
  也是审计建议的方向。否决(本次): 那会牵动 buildRunView / supervisor.evaluate /
  前端三态点 / runtime.json 结构版本, 是一次独立的、更大的重构;
  当前 150~400ms 的同步验尸用更小的代价拿到了同样的正确性。
- **让 killByPort 验尸失败时自动重试一次 SIGKILL**: 可能提高成功率。
  否决: 对「权限不足」与「进程处于 D 状态」这两类真实原因, 重试无效;
  而盲目升级到 SIGKILL 会绕过用户选择的信号语义。如实回报让用户决定更合适。

## Testing

npm run typecheck(server + web) 与 npm run build 通过;
node .agents/skills/hx-agent-notes/scripts/verify-all.ts 六门禁全过。

**关键部署教训(实测)**: docker restart hx-webx **不会**让改动生效 ——
compose 用的是 image: hx-webx:latest, 而 Dockerfile 是**多阶段构建**,
COPY server/dist 把编译产物**烧进镜像**。宿主 npm run build 只更新宿主 dist/,
容器内仍是旧的那份。必须 docker compose up -d --build。
验证方式: docker exec hx-webx grep -c setProbePolicy /app/server/dist/health.js
(重建前 0, 重建后 1)。

端到端实测(重建镜像后):

1. **杀死语义**: 注册测试服务并在其端口起一个真进程 -> POST .../kill {signal:SIGKILL}
   -> 返回 ok:true, unregistered:false; ss -ltn 确认**端口已释放**;
   GET /api/services/<name> -> **200**(不是 404), 元素仍在列表里。
2. **编辑**: PUT /api/services/<name> 改 description/startCommand/workdir -> 回读字段确实变了。
3. **抢跑**: gh-pool 侧 4 并发实测 -> 仅 1 个实例, EADDRINUSE 新增 0。
4. **恢复**: docker compose up -d --build 后 8 个原本 running 的服务全部自动回来
   (事件流出现「因服务端重启而消失, 正在恢复拉起」)。