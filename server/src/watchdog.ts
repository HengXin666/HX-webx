/**
 * 看护循环与埋点 —— 把 supervisor 的判定落到真实动作上, 并把每个动作写进事件流。
 *
 * 它做三件事, 每件都只有一个出口:
 *   ① 每 5s 巡一遍托管服务, 对"崩了的"按 supervisor 的判定重启或熔断;
 *   ② 把生命周期动作（启动/停止/崩溃/重启/熔断/停用/通知）落进 EventStore;
 *   ③ 需要吵醒人的时候调 Notifier。
 *
 * ## 为什么动作全是"定点调用"而不是监听
 *
 * 服务端没有 `exit` 事件源: 面板拉起的进程是 `detached` 的, 服务端只持有 PID,
 * 拿不到它的退出回调。所以"崩了"只能通过**轮询对账**发现 ——
 * 这与既有 `buildRunView` 里"声称在跑但 PID 没了 → 就地在 RUN 栏改判 failed"是同一份判据,
 * 看护只是在那份判据之后多做一件事。README/DECISIONS 里那句"不做重复的进程追踪"
 * 依然成立: 看护不新增进程语义, 它消费的是同一个运行态。
 *
 * ## 退避不靠 setTimeout
 *
 * `RESTART_DELAYS_MS` 里的 2s 退避在 tick 里 `await sleep()` 执行, 不用定时器 ——
 * 定时器会与"用户在这 2s 内点了停止"抢进程。sleep 之后重新确认一次
 * `stopRequested`/`state`, 用户的手动意图永远优先。
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
 */
import type { EventStore, OpsEventLevel } from './events.js';
import type { Notifier } from './notify.js';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import type { ServiceControl, LaunchVia } from './serviceControl.js';
// ServiceError 是**值**（要 instanceof），不能并进上面那条 type-only import
import { ServiceError } from './serviceControl.js';
import {
  CRASH_THRESHOLD,
  CRASH_WINDOW_MS,
  CIRCUIT_COOLDOWN_MS,
  Supervisor,
  adoptedRespawn,
  respawnOfRun,
  summarizeWatchdog,
  type OpsWatchdogItem,
} from './supervisor.js';
import type { RegisteredService } from './types.js';
import { checkHealth } from './processUtils.js';

/** 巡视频率。5s 的取舍：崩溃检测延迟 ≤5s，而每次 tick 只做内存判定 + 少数 HTTP 探活 */
export const WATCHDOG_INTERVAL_MS = 5_000;

/** 被 ServiceControl 调用的埋点钩子（在 serviceControl.ts 里声明接口，这里实现） */
export interface OpsHooks {
  onLaunched(name: string, via: LaunchVia): void;
  onStartFailed(name: string, via: LaunchVia, reason: string): void;
  onStopped(name: string, signal: string, message: string): void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface WatchdogDeps {
  registry: Registry;
  runtime: RuntimeStore;
  control: ServiceControl;
  events: EventStore;
  notifier: Notifier;
}

export class Watchdog implements OpsHooks {
  readonly supervisor: Supervisor;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private readonly enabled: boolean;

  constructor(private deps: WatchdogDeps) {
    this.supervisor = new Supervisor(deps.runtime);
    this.enabled = (process.env.HX_WEBX_WATCHDOG ?? '1') !== 'false';
  }

  /** 启动看护（服务端 listen 之后调用；回报第一轮统计，便于日志确认它真的在跑） */
  start(): { enabled: boolean; summary: ReturnType<typeof summarizeWatchdog> } {
    const summary = summarizeWatchdog(this.overview());
    const level: OpsEventLevel = summary.disabled > 0 ? 'warn' : 'info';
    this.deps.events.append({
      level,
      type: this.enabled ? 'watchdog.started' : 'watchdog.disabled',
      message: this.enabled
        ? `崩溃看护已启动（窗口 ${CRASH_WINDOW_MS / 1000}s / 阈值 ${CRASH_THRESHOLD} 次 / 熔断 ${CIRCUIT_COOLDOWN_MS / 1000}s / 连续熔断自动停用）`
        : '崩溃看护已关闭（HX_WEBX_WATCHDOG=false）',
      detail: {
        intervalMs: WATCHDOG_INTERVAL_MS,
        watched: summary.watched,
        armed: summary.armed,
        circuitOpen: summary.circuitOpen,
        autoDisabled: summary.disabled,
      },
    });
    if (this.enabled) {
      this.timer = setInterval(() => void this.tick('interval'), WATCHDOG_INTERVAL_MS);
      this.timer.unref();
      void this.tick('boot');
    }
    return { enabled: this.enabled, summary };
  }

  /** 看护循环（唯一入口；ticking 防重入 —— 一轮可能因退避 sleep 2s） */
  async tick(trigger: 'boot' | 'interval' | 'manual'): Promise<number> {
    if (!this.enabled) return 0;
    if (this.ticking) return 0;
    this.ticking = true;
    let acted = 0;
    try {
      for (const svc of this.deps.registry.list()) {
        try {
          if (await this.handle(svc)) acted += 1;
        } catch (err) {
          // 单个服务的看护异常不能中断整轮 —— 否则一个坏服务会冻住所有自愈
          this.deps.events.append({
            level: 'warn',
            type: 'watchdog.error',
            service: svc.name,
            message: `看护巡检 ${svc.name} 时出错: ${(err as Error).message}`,
            detail: { trigger },
          });
        }
      }
    } finally {
      this.ticking = false;
    }
    return acted;
  }

  /**
   * 单个服务的看护处理；返回是否真的做了动作（重启/熔断都算）。
   *
   * **不做 HTTP 探活，也不用健康检查结果**。
   *
   * 这是刻意的，也是这个循环能在 5s 间隔里跑几十个服务的原因：
   * 「服务崩了没有」的判据是 **PID 还在不在**（`buildRunView` 里 `isProcessAlive`），
   * 那是一次 `kill(pid, 0)` 系统调用，零网络、微秒级。早先版本每轮对每个服务
   * 发一次 HTTP 探活，实测最坏情况（全部离线：回环 v4/v6 各 2s 超时）单轮要 60s+，
   * 直接顶穿 5s 的巡检间隔 —— 而那份探活**对判定毫无贡献**：
   * `buildRunView` 里 `state` 只由 `run.state` 与 PID 存活决定，`probedOnline` 只影响
   * 一句展示用的 note。
   *
   * 所以本循环是「内存判定 + PID 存活」的纯本地循环；端口健康检查仍归 panel 列表与
   * 15s 兜底清扫那一份（同一事实不设两处判据）。
   *
   * 守护化的服务（命令 fork 后自己退出）从看护里排除：它没有可查的 PID，
   * 判活只能靠端口探活，而"端口不通"分不清是进程死了还是只是没起完 ——
   * 贸然重启会把慢启动的服务反复打断。这类服务在面板上明确显示"运行中(守护)"。
   *
   * 2026-10-05 例外：**基建级服务（critical）不排除**。
   *   守护化的基建服务恰恰是最容易悄悄躺平的一类 —— 没有 PID 可查，
   *   `buildRunView` 只能拿 `probedOnline` 判，而看护自己又不做探活（见上），
   *   于是它一旦端口掉了就**没有任何机制会再拉它**（实测 hx-pxy 正是如此：
   *   daemonized:true + 无人看护 = 永久"已在运行"而端口空着）。
   *   基建服务的约定是"除非用户手动停止，否则永远在"，这条排除对它不成立。
   *   所以基建服务走**端口探活**这一条额外路径（仅对它，代价可控）。
   */
  private async handle(svc: RegisteredService): Promise<boolean> {
    const run = this.deps.runtime.get(svc.name);
    if (!run) return false;
    if (run.daemonized && svc.critical !== true) return false;

    // 基建 + 守护化：没有 PID 可查，只能探端口。这是看护里**唯一**做网络探活的地方，
    // 且只对标了 critical 的服务做 —— 普通守护化服务仍按"不打扰"处理。
    // 探活失败不直接当崩溃：交给下面的 evaluate 走正常的崩溃/熔断记账，
    // 免得慢启动的基建服务刚起就被判死。
    let view = this.deps.control.buildRunView(svc, false);
    // 基建级服务一律探端口，不只守护化的那些：外层进程在（pid 可查）不代表里层在，
    // hx-pxy 的 nsenter 外壳活着而 run.sh 早退，pid 判活看不出任何异常。
    if (svc.critical === true) {
      const online = await checkHealth(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', 1500);
      view = this.deps.control.buildRunView(svc, online);
      // 端口确实不通 -> 把"声称在跑"改判成失败，evaluate 才看得见它
      if (!online && view.state !== 'running') {
        this.deps.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
        view = this.deps.control.buildRunView(svc, false);
      }
    }

    // 观测登记 + 恢复复位（都在"这一轮看到它活着"这条分支里）：
    //   ① `seenRunning` —— 之后它再死才算崩溃；没有它，那些**升级前就已退出**的陈年记录
    //      （实测本机有 7 条，最老的 13.9 天前）会被当成"刚崩了"而被逐个拉起。
    //   ② 稳定运行满一个恢复窗口 -> 连续熔断计数清零（见 RECOVERY_STABLE_MS）。
    if (view.state === 'running') {
      const rs = respawnOfRun(run);
      if (!rs?.seenRunning) {
        this.deps.runtime.patch(svc.name, {
          respawn: { ...(rs ?? adoptedRespawn()), seenRunning: true },
        });
      } else {
        const resetFrom = this.supervisor.observeRunning({ ...run, name: svc.name }, true);
        if (resetFrom > 0) {
          this.deps.events.append({
            level: 'info',
            type: 'service.circuit_reset',
            service: svc.name,
            message: `${svc.name} 已稳定运行超过恢复窗口，连续熔断计数清零`,
            detail: { prevCircuitOpenCount: resetFrom },
          });
        }
      }
    }

    const action = this.supervisor.evaluate({ service: svc, view, online: false });
    if (!action) return false;

    if (action.kind === 'circuit-open') {
      await this.emitCircuit(svc, action.fatal, action.crashCount, action.reason, action.until);
      return true;
    }

    // ---- 重启 ----
    if (action.fromBoot) {
      // 服务端重启后的恢复：措辞必须是"恢复"而不是"异常退出"（见 ManagedRun.bootRecoveredAt）。
      this.deps.events.append({
        level: 'info',
        type: 'service.restarting',
        service: svc.name,
        message: `${svc.name} 因服务端重启而消失，正在恢复拉起（不计入崩溃）`,
        detail: { fromBoot: true },
      });
    }
    if (action.afterCircuit) {
      // 冷却结束的重试：与"崩了再拉"是两件事，提示语必须区分，
      // 否则用户在事件流里看到"异常退出"会以为服务又崩了一次。
      this.deps.events.append({
        level: 'info',
        type: 'service.restarting',
        service: svc.name,
        message: `${svc.name} 熔断冷却结束，重新拉起（崩溃计数已重置）`,
        detail: { afterCircuit: true },
      });
    }
    if (action.delayMs > 0) {
      this.deps.events.append({
        level: 'warn',
        type: 'service.restarting',
        service: svc.name,
        message: `${svc.name} 异常退出，${action.delayMs}ms 后自动重启（${CRASH_WINDOW_MS / 1000}s 内第 ${action.crashCount} 次）`,
        detail: { delayMs: action.delayMs, crashCount: action.crashCount },
      });
      await sleep(action.delayMs);
    }
    // 动手前**无条件**复核一次（2026-10-11 修）。
    //
    // 早先这段复核只挂在 `action.delayMs > 0` 分支里，而 delayMs 为 0 是常态
    // （窗口内第 1 次崩溃 = 立即重启）。于是从 `handle()` 开头读 view 到真正 spawn
    // 之间没有任何原子性：用户在这个窗口里点了「停止」或「启动」，看护仍会基于
    // **陈旧的 view** 再 spawn 一个实例 —— 两个实例抢同一端口，第二个 EADDRINUSE，
    // 被记成连崩，一路走到「看护自动停用」。
    //
    // `start()` 里新加的单实例闸门只能挡住「两次 start 重叠」，挡不住这种
    // 「基于陈旧判定发起的重启」，所以复核必须提到所有重启路径上。
    const fresh = this.deps.runtime.get(svc.name);
    if (!fresh || fresh.stopRequested || fresh.state === 'running') return true;
    await this.restart(svc, action.crashCount, action.fromBoot === true);
    return true;
  }

  private async restart(svc: RegisteredService, crashCount: number, fromBoot = false): Promise<void> {
    try {
      const r = await this.deps.control.start(svc, { via: 'watchdog' });
      await this.notify('info', svc.name, {
        title: fromBoot ? `服务端重启后已恢复服务：${svc.name}` : `服务已自动重启：${svc.name}`,
        body:
          (fromBoot
            ? `面板重建导致进程消失，已恢复拉起`
            : `崩溃 ${crashCount} 次后由看护拉起`) +
          `（PID ${r.pid}，端口 ${svc.port}` +
          `${r.online ? ` 已就绪 ${r.readyMs ?? '?'}ms` : ' 仍未就绪'}）。`,
        tag: `hx-webx:restart:${svc.name}`,
      });
      return;
    } catch (err) {
      // 事件已经由 `ServiceControl.start` 通过 hooks 记过了（唯一记账点），
      // 这里**不能再记一条** —— 早先版本两处都记，导致同一个失败在事件流里出现两遍，
      // 而且两条措辞还不一样。本块唯一的职责是：
      //   把这次"重启失败"当成一次新的崩溃（刷新 exitAt），否则同一份 exitAt
      //   会被 supervisor 的去重闸门挡住，服务就永远停在那里再也没人拉。
      void err; // 错误细节已由 onStartFailed 写进事件流
      //
      // 「另一次启动正在飞」不是崩溃（2026-10-11）：面板与看护抢跑时，后到的那个
      // 会被 ServiceControl 的单实例闸门挡回 409。此时绝不能把它记成一次崩溃 ——
      // 否则我们一边修抢跑、一边又用这条 patch 把在飞的那次启动改判成 failed，
      // 等于把刚修好的循环从另一头接回来。让在飞的那次跑完，它自己会写 running。
      if (err instanceof ServiceError && err.status === 409) return;
      //
      // ⚠️ 这里**绝不能**动 stopRequested（2026-10-11 修）。
      // 早先这行把它抹成 false，而 start() 的就绪窗口有 8s —— 用户在这 8s 内
      // 点「停止」，stop() 写入的 stopRequested: true 会被这一行覆盖，
      // 下一轮 evaluate 不再被挡住，于是**继续拉**，手点停止变成打地鼠。
      // 这与 supervisor.ts 第 2 条边界（「用户停的绝不重启」）直接冲突。
      //
      // 本块只需要刷新 exitAt（让 supervisor 的去重闸门放行），用户意图不归它管。
      this.deps.runtime.patch(svc.name, { state: 'failed', pid: null, exitAt: Date.now() });
    }
  }

  private async emitCircuit(
    svc: RegisteredService,
    fatal: boolean,
    crashCount: number,
    reason: string,
    until: number | null,
  ): Promise<void> {
    const cooldownSec = until ? Math.round((until - Date.now()) / 1000) : 0;
    this.deps.events.append({
      level: 'error',
      type: 'service.circuit_open',
      service: svc.name,
      message: fatal
        ? `${svc.name} 连崩被熔断, 看护已自动停用（${reason}）`
        : `${svc.name} ${CRASH_WINDOW_MS / 1000}s 内连崩 ${crashCount} 次, 已熔断 ${cooldownSec}s`,
      detail: { crashCount, fatal, cooldownSec, reason },
    });
    if (fatal) {
      this.deps.events.append({
        level: 'error',
        type: 'service.auto_disabled',
        service: svc.name,
        message: `${svc.name} 看护已自动停用（需人工处理后手动启动）`,
        detail: { reason },
      });
    }
    await this.notify('error', svc.name, {
      title: fatal ? `已熔断并停用看护：${svc.name}` : `服务连崩已熔断：${svc.name}`,
      body: fatal
        ? `连崩 ${crashCount} 次后连续熔断，看护已自动停用，不会继续重启。请修复后手动启动。`
        : `连崩 ${crashCount} 次，已停止自动重启 ${cooldownSec}s；冷却后会再试一次。`,
      tag: `hx-webx:circuit:${svc.name}`,
    });
  }

  /** 发通知 + 把结果如实写进事件流（发不出去也记，不假装发过） */
  async notify(
    level: OpsEventLevel,
    service: string | undefined,
    req: { title: string; body: string; tag: string },
  ): Promise<void> {
    const urgency = level === 'error' ? 'critical' : level === 'warn' ? 'normal' : 'low';
    const result = await this.deps.notifier.send({ ...req, urgency });
    if (result.ok) {
      this.deps.events.append({
        level: 'info',
        type: 'notify.sent',
        service,
        message: `已发送桌面通知: ${req.title}`,
        detail: { urgency },
      });
      return;
    }
    this.deps.events.append({
      level: result.deduped ? 'info' : 'warn',
      type: result.deduped ? 'notify.skipped' : 'notify.failed',
      service,
      message: `${req.title} — 通知未送达: ${result.reason ?? '未知原因'}`,
      detail: { urgency },
    });
  }

  // ────────────────────────── ServiceControl 埋点 ──────────────────────────

  /**
   * 启动即将发生：非看护来源时重置看护状态（清崩溃窗口，并处理"被自动停用后重新纳入"）。
   * 放在动作之前而不是成功之后 —— 见 serviceControl.ts 里 OpsHooks 的说明。
   */
  onLaunchAttempt(name: string, via: LaunchVia): void {
    if (via === 'watchdog') return; // 看护自己的重启必须续接计数，不能重置
    this.supervisor.reset(
      name,
      via === 'panel' ? '面板手动启动，看护计数已清零' : '自启编排拉起，看护计数已清零',
    );
  }

  /** 面板/看护/自启拉起成功后：写事件；看护状态按来源分别处理 */
  onLaunched(name: string, via: LaunchVia): void {
    const run = this.deps.runtime.get(name);
    if (via === 'watchdog') {
      // 看护自己拉起来的：续接计数（supervisor.evaluate 已经把状态写好了），
      // 这里只把"还欠一次退避"清掉 —— 退避已经由 evaluate + sleep 执行过了。
      this.deps.runtime.patch(name, {
        respawn: { ...(respawnOfRun(run) ?? adoptedRespawn()), nextDelayMs: 0 },
      });
    }
    this.deps.events.append({
      level: 'info',
      type: 'service.started',
      service: name,
      message:
        via === 'watchdog'
          ? `${name} 已由看护自动重启`
          : via === 'autostart'
            ? `${name} 已由自启编排拉起`
            : `${name} 已由面板启动`,
      detail: { via, pid: run?.pid ?? null },
    });
  }

  onStartFailed(name: string, via: LaunchVia, reason: string): void {
    // 措辞按来源区分（"自动重启失败"与"手动启动失败"对用户是两件事），
    // 但仍是**一条**记录 —— 同一个失败只允许有一处记账。
    const what = via === 'watchdog' ? '自动重启失败' : via === 'autostart' ? '自启启动失败' : '启动失败';
    this.deps.events.append({
      level: 'error',
      type: 'service.start_failed',
      service: name,
      message: `${name} ${what}: ${reason}`,
      detail: { via },
    });
  }

  onStopped(name: string, signal: string, message: string): void {
    this.supervisor.reset(name, '手动停止，看护计数已清零');
    this.deps.events.append({
      level: 'info',
      type: 'service.stopped',
      service: name,
      message: `${name} 已被停止（${signal}）: ${message}`,
      detail: { signal },
    });
  }

  /**
   * 面板「杀死」（2026-10-05）。
   *
   * 与 `onStopped` 分开记的原因不只是措辞：kill 是**按端口反查 PID**，
   * 杀到的可能不是面板 spawn 的那一组（用户在终端起的进程也会被清掉），
   * 所以这里要把真实被杀的 PID 与"注册项是否被一并移除"写进 detail ——
   * 「面板说杀掉了但进程还在」「杀死之后再也起不来」这类问题，
   * 事件流里必须能一眼看出当时到底杀了谁、有没有顺手注销。
   */
  onKilled(name: string, signal: string, pids: number[], unregistered: boolean): void {
    this.supervisor.reset(name, '手动杀死，看护计数已清零');
    // 2026-10-11：`unregistered` 恒为 false（「杀死」不再摘注册项，见
    // ServiceControl.killByPort）。参数与 detail 字段保留，是为了让事件流的历史
    // 记录仍能区分旧行为（那些记录里确实写着 unregistered:true），
    // 但措辞不再出现「并已移除注册」—— 那个行为已经被明确否决。
    void unregistered;
    this.deps.events.append({
      level: 'warn',
      type: 'service.killed',
      service: name,
      message: `${name} 已被${signal === 'SIGKILL' ? '强制杀死' : '终止'}（${signal}），注册项保留`,
      detail: { signal, pids: pids.join(','), unregistered: false },
    });
  }

  // ────────────────────────── 面板接口用 ──────────────────────────

  /** 看护总览（含每个服务当前在窗口内的崩溃数、熔断截止、停用原因） */
  overview(): OpsWatchdogItem[] {
    return this.supervisor.overview(this.deps.registry.list());
  }

  /** 手动开关某个服务的看护 */
  setEnabled(svc: RegisteredService, enabled: boolean): OpsWatchdogItem {
    this.supervisor.setEnabled(svc, enabled);
    this.deps.events.append({
      level: 'info',
      type: 'watchdog.enabled',
      service: svc.name,
      message: enabled ? `已开启 ${svc.name} 的崩溃看护` : `已关闭 ${svc.name} 的崩溃看护`,
      detail: { enabled },
    });
    return this.overview().find((i) => i.name === svc.name)!;
  }

  /** 通知通道体检（面板「发一条测试通知」用） */
  async testNotify(): Promise<{ ok: boolean; reason?: string; source?: string }> {
    const before = this.deps.notifier.availability();
    if (!before.available) return { ok: false, reason: before.reason };
    const result = await this.deps.notifier.send({
      title: 'HX-WebX 通知通道自检',
      body: `通道可用（来源进程 ${before.source}）。收到这条说明服务崩溃时你能被及时叫醒。`,
      urgency: 'low',
      tag: 'hx-webx:selftest',
    });
    if (result.ok) return { ok: true, source: before.source };
    return { ok: false, reason: result.reason, source: before.source };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.deps.events.append({
      level: 'info',
      type: 'watchdog.stopped',
      message: '崩溃看护已停止巡检',
    });
  }
}
