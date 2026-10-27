# Agent Note: 面板「杀死」必须同步托管记录, 否则服务再也起不来

Status: implemented

## Problem

面板上「杀死」(POST `/api/services/:name/kill`) 与「停止」(POST `/api/services/:name/stop`)
是**两条不同的路径**, 但只有后者会更新托管记录:

- `stop()` 走**进程组**语义: 只碰面板自己 spawn 的那一组, 并在结束后把
  `runtime.json` 里的记录改成 `state:'stopped' / stopRequested:true`。
- `kill` 走**端口**语义: 按端口反查 PID 逐个发信号就返回, 一行托管记录都没动。

于是 `runtime.json` 里留下 `state:'running' / pid:<已死的 PID>`, 而 `start()` 的
重复启动闸门正是 `isAlive(prev)`(`state === 'running'` 且 `pid` 存活)。两条分支都是死局:

- 被杀的 pid 尚未被回收 -> `isProcessAlive` 为真 -> 409「已在运行, 无需重复启动」;
- 被杀的 pid 已被系统复分配给别的进程 -> 同样 409, 且更糟: 面板以为"已经在跑"。

用户的视角是「杀死之后这个服务就再也起不来了」, 而进程其实早就没了、端口也是空的。
实测 gh-pool: 杀死后 `runtime.json` 仍是 `state:"running", pid:2635034`, 而该 PID 已不存在。

更难受的是**排查不到**: 这次动作在事件流里**完全没有痕迹**(`OpsEventType` 里没有
kill 这一类), 只有一个 toast 说"已强制杀死"。所以"刚才谁杀的、杀了谁、注册项还在不在"
三件事全靠猜。

## Decision

把整段「按端口杀 + 同步托管记录 + 埋点」下沉进业务层 `ServiceControl.killByPort()`。

> **2026-10-11 修正**: 本 note 原先还写了"路由层只保留注册表语义(SIGKILL 后连注册项一起摘掉)"。
> 那条被推翻了 —— SIGKILL 顺手摘注册项会让用户点「杀死」时看到元素从列表消失。
> 现在 kill 两种信号都**只杀进程、保留注册**。见
> `2026-10-11-kill-must-not-unregister.md`。本 note 剩下的部分(托管记录必须被放开)依然有效。

```ts
// serviceControl.ts
async killByPort(svc, signal): Promise<KillByPortResult>
  // 1. findProcessOnPort -> 逐个 killProcess
  // 2. releaseRun(): state='stopped' / pid=null / pgid=null / stopRequested=true
  // 3. hooks.onKilled(...)
```

三条要点:

1. **`stopRequested: true` 不是可选装饰**。看护 5s 一轮巡检, 看到"声称在跑但进程没了"
   会当成崩溃去拉起 —— 没有它, 用户刚亲手杀死的服务会被立刻拉回来(打地鼠)。
   这与 `supervisor.ts` 第 2 条边界(用户停的绝不重启)是同一条规则。
2. **端口上没有进程也要往下走**。服务可能早死了而托管记录还没对账, 此时"点杀死"
   这个动作本身就是用户的明确意图 —— 照样把状态放开, 再如实返回 404。
   否则"注册项声称在跑、端口却是空的"这个状态会永远卡住下一次启动。
3. **新增 `service.killed` 事件**, `detail` 里带上真实被杀的 PID 与 `unregistered`。
   「面板说杀掉了但进程还在」「杀死之后再也起不来」这类问题, 事件流里必须一眼看出
   当时杀了谁、有没有顺手注销。级别取 `warn`: 它是破坏性动作, 不是日常启停。

前端同步补措辞: 确认行与 toast 都要说清这次动作到底做了什么。
(2026-10-11 修正后, 这两处文案改成"注册项保留、可直接再启动" —— 见上面那篇新 note。)

## Consequences

- 「杀死」与「停止」在托管记录上收敛到同一处语义: 两者都留下
  `state:'stopped' / stopRequested:true`, 看护都不回拉。进程语义仍然只有一处
  (`ServiceControl`), 组编排与看护都只是它的调用方。
- `kill` 的响应体新增 `released` / `unregistered` / `removedFromGroups` 三个字段。
  旧调用方(只认 `results`)不受影响 —— 它们是纯增量。
  (2026-10-11 后 `unregistered` 恒为 `false` / `removedFromGroups` 恒为空: 字段保留是为了不破坏
  已有调用方的形状, 但 kill 路径不再产出它们。)
- ~~「SIGKILL 会连注册项一起移除」现在在三个地方都写明了~~
  → 2026-10-11 起不再成立: 注册项一律保留, 移除是独立的 `DELETE`。
- `OpsEventType` 多了一个 `service.killed`; 前端事件筛选下拉里会因此多出一个命中项 ——
  这与既有约定一致(声明了却没人写的类型才是该避免的)。

## Alternatives considered

- **什么都不做 / 让用户改用「停止」**: 看起来最省事 —— 「停止」本来就同步状态。
  但它只在有托管记录时可用(`canStop`), 而用户手工在终端起的服务**没有**托管记录,
  那正是最需要「按端口杀」的场景。让这条路永远处于半残状态, 是把缺陷固化成用法。
  否决。
- **在路由层直接调 `runtime.patch()`**: 改动最小, 一行就能同步状态。
  但埋点钩子是 `ServiceControl` 的私有成员, 路由层够不着 —— 于是事件流仍然
  记不下这次动作, 而"没有痕迹"正是本次排查之所以困难的一半原因。
  另外进程语义散到路由层后, 「停止」与「杀死」的状态同步就有了两处判据,
  迟早再次不同步(本仓在 `cached()` / `verdict_of()` 上栽过同一类跟头)。
  否决。
- **在 15s 兜底清扫里加一条"pid 死了就把 running 改判 failed"**: 能让状态最终收敛,
  但那是最坏的一种修法 —— 故障期间的启动请求照样被挡, 只是过十几秒自己好了,
  用户看到的是"偶尔起不来、重试又行了"的幽灵故障, 比稳定失败更难查。否决。

## Verification

杀前 `runtime.json`: `{"state":"running","pid":2635034}`。
SIGKILL 之后: `{"state":"stopped","pid":null,"stopRequested":true}`, 响应带
`released:true / unregistered:true / removedFromGroups:["gh-pool"]`;
事件流落一行 `service.killed`, `detail={"signal":"SIGKILL","pids":"2635055","unregistered":true}`。
重新登记后启动: 416ms 就绪、`online:true`。看护未把杀掉的服务拉回。
