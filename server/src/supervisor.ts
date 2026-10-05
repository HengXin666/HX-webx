/**
 * 看护判定 —— 「崩了要不要拉起来」的唯一判据所在地。
 *
 * 这个文件**只判定, 不执行**: 拉起进程、发通知、写事件都在 watchdog.ts。
 * 理由与本仓既有分层一致 —— 一个事实的判据只允许有一处; 判定散在调度循环里,
 * 就会出现"面板说 A、日志说 B"。
 *
 * ## 三条边界（都不许放宽）
 *
 * 1. **只接管面板托管过的服务**。`runtime.json` 里没有记录 = 用户在终端起的,
 *    崩了也不许自动拉起 —— 与「停止只停面板托管的进程组」是同一条边界。
 * 2. **用户停的绝不重启**。`stopRequested` 直接放行, 否则手点「停止」会变成打地鼠。
 * 3. **没有 startCommand 就不看护**。无从拉起, 记成"未看护"而不是"重启失败"。
 *
 * ## 四个判据（都可实测）
 *
 * | 判据 | 值 | 说明 |
 * | --- | --- | --- |
 * | 崩溃窗口 | 60s | 用户原话「1 分钟内」 |
 * | 熔断阈值 | 3 次 | 用户原话「崩溃超过 3 次」→ 第 3 次触发 |
 * | 重启延迟 | 0 / 2s | 窗口内第 1、2 次崩溃的延迟阶梯 |
 * | 熔断冷却 | 30s | 冷却结束后**允许一次干净的重试**（清空崩溃窗口） |
 * | 自动停用 | 60s 内 2 次熔断 | 慢速抖动不能无期限容忍 |
 *
 * 熔断**立即生效, 不等窗口结束**: 0.2s/0.4s/0.6s 连崩三次也是连崩三次,
 * 要求"等满 60s 确认不足 3 次"会把恢复时间从 0.6s 拖到 60s, 与自动重启的目的相反。
 *
 * 看护状态存在 `ManagedRun.respawn`（`data/runtime.json`, 结构版本 2）而不是
 * `data/autostart.json`: 前者是**驱动动作的输入**, 后者是给人看的报告;
 * 且熔断的价值正在于**跨服务端重启仍然记住** —— 纯内存计数做不到这件事。
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
 */
import type { RuntimeStore } from './runtime.js';
import type { RegisteredService, RespawnState, RunView } from './types.js';

/** 崩溃窗口：这么长时间内的崩溃算作"同一场事故" */
export const CRASH_WINDOW_MS = 60_000;
/** 窗口内崩溃到第几次触发熔断 */
export const CRASH_THRESHOLD = 3;
/** 窗口内第 N 次崩溃对应的重启延迟（index = N-1） */
export const RESTART_DELAYS_MS = [0, 2_000] as const;
/** 熔断后的冷却时长；冷却结束允许一次干净重试 */
export const CIRCUIT_COOLDOWN_MS = 30_000;
/**
 * 连续熔断几次就自动停用看护。
 *
 * ★ 判据是**连续**熔断，不是"某时间窗内熔断几次"。实测证明时间窗版本不可达：
 *   一次「熔断 → 冷却 30s → 重试 → 再连崩 3 次(约 20~27s)」最少要 50s 以上，
 *   而窗口只要设成 60s，第二次熔断就落在窗口外、计数被清零 ——
 *   于是"自动停用"这条路**永远走不到**（实测两次熔断相隔 65s，计数始终是 1）。
 *   两个互相冲突的常量等于一条死代码，这里把时间窗整个去掉。
 *
 * ★ 2026-10-05：**基建级服务（critical）不适用这条**。见下面的 canAutoDisable。
 */
export const AUTO_DISABLE_CIRCUITS = 2;

/**
 * 基建级服务的退避阶梯（ms）—— 熔断之后依次取这个值，到顶就不再增长。
 *
 * 30s → 1m → 2m → 5m：前两档是"它可能在自我恢复（端口释放 / 依赖起来）"，
 * 后两档是"大概率要人介入了，但**仍然不许放弃**"。
 * 上限取 5m 而不是无限增长：退避超过 5m 时，"看护还在等"与"看护已经死了"
 * 对用户已经没有区别，而 5m 一次的重试足以在用户修好外部依赖后自动接上。
 */
export const CRITICAL_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;

/**
 * 「允许自动停用看护」的唯一判据（★ 2026-10-05）。
 *
 * 为什么单独一个函数：这条边界会被 evaluate 与 setEnabled 两处引用，
 * 而它判的是**服务的性质**（基建 vs 普通），不是当前状态 ——
 * 散在两处就迟早出现"面板说已停用、判定侧还在重试"的分歧。
 *
 * 基建服务**永不自动停用**的理由：停用看护 = 编排层宣布放弃，
 * 而"出口代理挂了"这件事不会因为编排层放弃而变得不重要 ——
 * 恰恰相反，它每多躺一分钟，挂在它上面的业务就多不可用一分钟。
 */
export function canAutoDisable(svc: RegisteredService): boolean {
  return svc.critical !== true;
}

/** 基建服务第 N 次熔断后的退避时长（index = 熔断次数 - 1，到顶取最后一个） */
export function criticalBackoffMs(circuitOpenCount: number): number {
  const i = Math.max(0, circuitOpenCount - 1);
  return CRITICAL_BACKOFF_MS[Math.min(i, CRITICAL_BACKOFF_MS.length - 1)]!;
}
/**
 * 稳定运行多久算"已恢复"（连续熔断计数清零）。
 *
 * 它是熔断计数的**唯一复位条件**（手动启停另有一套：reset() 直接清零）。
 * 没有它，一台服务跑了几小时又崩 3 次时会带着几个月前的旧账立刻被停用 ——
 * 那是把"曾经抖动过"当成"现在不可信"。
 */
export const RECOVERY_STABLE_MS = 60_000;
/** crashTimes 最多保留的条数（防病态场景把 runtime.json 撑大） */
const CRASH_TIMES_MAX = 12;

export function defaultRespawn(): RespawnState {
  return {
    enabled: false,
    autoRestarts: 0,
    nextDelayMs: 0,
    circuitOpenCount: 0,
    crashTimes: [],
  };
}

/**
 * 旧托管记录（早于看护功能，没有 `respawn` 字段）的判定。
 *
 * 它与"用户手动关掉了看护"是**两件不同的事**，不能混：
 * 前者根本没被问过，默认纳入看护才符合"面板启动的服务自动获得自愈"；
 * 后者是明确的用户意图，必须尊重。
 * 所以这里返回 enabled: true，而 `seenRunning` 仍为假 —— 于是它会被纳入看护，
 * 但在看护**亲眼见到它跑起来**之前不会因为陈旧的 failed 状态被贸然拉起。
 */
export function adoptedRespawn(): RespawnState {
  return { ...defaultRespawn(), enabled: true, note: '由旧托管记录纳入看护（等待首次观测）' };
}

/** 看护决定 */
export type SupervisorAction =
  | {
      kind: 'restart';
      delayMs: number;
      crashCount: number;
      reason: string;
      /** 这次重启是"熔断冷却结束后的重试"（与"崩了再拉"在提示语上要区分） */
      afterCircuit?: boolean;
      /**
       * 这次重启是**服务端重启后的恢复**（进程死于容器/服务端重建，而非自身崩溃）。
       * 与"崩了再拉"在账上完全不同：**不累加崩溃计数**，措辞也不是"异常退出"。
       */
      fromBoot?: boolean;
    }
  | {
      kind: 'circuit-open';
      /** 冷却结束时刻；自动停用时为 null（不再有下一次） */
      until: number | null;
      crashCount: number;
      fatal: boolean;
      reason: string;
    };

export interface WatchdogTarget {
  service: RegisteredService;
  /** 由 serviceControl.buildRunView 现算的运行态（判活只在那一个地方） */
  view: RunView;
  online: boolean;
}

/**
 * 托管记录的看护状态 —— **全仓唯一的取用入口**。
 *
 * 为什么不做成 `run.respawn ?? defaultRespawn()` 散在各处：
 * 那两个默认值的**语义完全不同**——
 *   · `defaultRespawn()`  = "还没有看护这个东西"（enabled: false）
 *   · `adoptedRespawn()`  = "这条记录早于看护功能，应当纳入，但还没被观测过"
 * 混用会让升级后的旧记录在面板上显示"看护已关"，而实际判定侧又按"纳入看护"处理。
 */
export function respawnOfRun(run: { respawn?: RespawnState } | undefined): RespawnState | undefined {
  if (!run) return undefined;
  return run.respawn ?? adoptedRespawn();
}

/**
 * supervisor 判定所需的托管记录快照 —— 刻意只声明它真正读取的字段。
 * 这样"看护读哪些字段"是类型可见的：加一个字段就读不到，必须显式改这里。
 */
export interface ManagedRunSnapshot {
  name: string;
  startedAt?: number;
  respawn?: RespawnState;
}

export class Supervisor {
  constructor(private runtime: RuntimeStore) {}

  /** 该服务的看护状态（没有托管记录时返回 undefined） */
  stateOf(name: string): RespawnState | undefined {
    return respawnOfRun(this.runtime.get(name));
  }

  /** 看护是否真的会执行（托管记录 + 开关 + 配置 三者都成立） */
  armable(svc: RegisteredService): boolean {
    const run = this.runtime.get(svc.name);
    if (!run) return false;
    return Boolean(svc.startCommand?.trim()) && Boolean(svc.workdir?.trim());
  }

  /** 手动开关看护（面板按钮 / API）。关掉时同时清空崩溃窗口, 避免"关一下再开"绕过熔断 */
  setEnabled(svc: RegisteredService, enabled: boolean): RespawnState {
    const run = this.runtime.get(svc.name);
    if (!run) throw new Error(`${svc.name} 不是面板启动的，没有可看护的托管记录`);
    const next: RespawnState = { ...(run.respawn ?? defaultRespawn()), enabled };
    if (!enabled) {
      next.crashTimes = [];
      next.circuitOpenUntil = undefined;
      next.disabledAt = undefined;
      next.disabledReason = undefined;
      next.circuitOpenCount = 0;
      next.firstCircuitOpenAt = undefined;
      // 同一个「已处理过的退出」标记也要清掉：否则关掉再打开时，
      // 那道去重闸门会拦住这台服务当前这一次真实的崩溃。
      next.lastHandledExitAt = undefined;
      next.nextAttemptAt = undefined;
      next.note = '看护已手动关闭';
    } else {
      next.nextAttemptAt = undefined;
      next.note = '看护已手动开启';
    }
    this.runtime.patch(svc.name, { respawn: next });
    return next;
  }

  /**
   * 手动动作（用户点启动/停止）后重置看护状态，并**区分两种"关"**：
   *
   *   · 系统自动停用（`disabledAt` 有值）→ 用户的这次动作就是"再试一次"，
   *     必须**重新纳入看护**（enabled: true），否则用户修好了服务点启动，
   *     看护仍然是死的 —— 他得再找一个开关去打开它，而那正是"自动停用"该有的体验吗？不是。
   *   · 用户自己关掉的开关（enabled: false 且没有 disabledAt）→ **保持关闭**。
   *     这是明确的用户意图，不能因为"他点了启动"就擅自打开。
   *
   * 实测踩过：早先版本无条件保留 `enabled`，于是被自动停用的服务即使手动启动
   * 也永远不会被重新看护，而注释里写的却是"用户按了启动就是在说再试一次"。
   */
  reset(name: string, note: string): void {
    const run = this.runtime.get(name);
    if (!run?.respawn) return;
    const wasAutoDisabled = run.respawn.disabledAt !== undefined;
    const next: RespawnState = {
      ...defaultRespawn(),
      enabled: wasAutoDisabled ? true : run.respawn.enabled,
      autoRestarts: run.respawn.autoRestarts,
      // `seenRunning` 是"自这条托管记录建立以来，我看护有没有亲眼见它跑过"这个**事实**，
      // 不是可以重置的计数 —— 重置它会让"启动后立刻崩溃"的循环被跳过一轮。
      // （调用方 `serviceControl.start` 已在建立记录时把它置真。）
      seenRunning: run.respawn.seenRunning,
      note: wasAutoDisabled ? `${note}（看护已重新纳入）` : note,
    };
    this.runtime.patch(name, { respawn: next });
  }

  /**
   * 判定一个服务此刻该不该被看护动作。
   *
   * 会**就地提交**新的看护状态（崩溃计数、熔断、停用都落盘）, 但**不执行**副作用。
   * 返回 null = 无事可做（正常/未托管/用户停的/没配命令/冷却中）。
   */
  evaluate(target: WatchdogTarget): SupervisorAction | null {
    const { service: svc, view } = target;
    const run = this.runtime.get(svc.name);
    if (!run) return null; // 手起的服务, 永不接管
    if (run.stopRequested) return null; // 用户停的, 绝不回拉
    if (view.state !== 'failed') return null; // running / stopped / unmanaged 都不动

    const rs: RespawnState = { ...(run.respawn ?? adoptedRespawn()) };
    // ★ 2026-10-05：基建服务**不能被历史伤疤永久锁死**。
    //
    // `disabledAt` 是"上一版看护已经放弃它"的墓碑。hx-pxy 现在就带着这块碑：
    // 它是**上一版代码**在 07:49 判的自动停用，而新代码已经改成永不放弃 ——
    // 如果这里无条件放行那块旧碑，新策略对这个服务就永远不生效，
    // 用户必须手工去 runtime.json 里挖坟，或者重新登记一遍服务。
    // 所以对 critical 服务，遇到 disabledAt 就地**撤销并重新纳入**（只做这一次）。
    if (rs.disabledAt) {
      if (svc.critical !== true) return null; // 普通服务：已自动停用，等用户手动启动
      rs.disabledAt = undefined;
      rs.disabledReason = undefined;
      rs.enabled = true;
      rs.crashTimes = [];
      rs.circuitOpenUntil = undefined;
      rs.firstCircuitOpenAt = undefined;
      rs.lastHandledExitAt = undefined;
      rs.nextAttemptAt = undefined;
      // 熔断次数**保留**：它不是"这次抖了几次"的计数，而是"这台机器为它重启过几轮"的账，
      // 清掉会让退避阶梯从头开始，等于把一场持久故障伪装成第一次。
      rs.note = '基建服务：撤销历史自动停用，已重新纳入看护（永不放弃）';
      this.runtime.patch(svc.name, { respawn: rs });
    }
    if (!svc.startCommand?.trim() || !svc.workdir?.trim()) {
      if (rs.note !== '缺少启动命令或项目路径，无法看护') {
        this.runtime.patch(svc.name, {
          respawn: { ...rs, note: '缺少启动命令或项目路径，无法看护' },
        });
      }
      return null;
    }
    if (!rs.enabled) return null; // 看护开着才动作（默认面板启动即纳入）

    // 没亲眼见过它跑 = 这条 failed 是**历史**而不是崩溃（服务端重启过 / 早于看护功能），
    // 不追认重启。见 RespawnState.seenRunning 的说明。
    if (!rs.seenRunning) {
      if (rs.note !== '未经观测（启动前已退出），不追认重启') {
        this.runtime.patch(svc.name, {
          respawn: { ...rs, note: '未经观测（启动前已退出），不追认重启' },
        });
      }
      return null;
    }

    const now = Date.now();

    // ── 服务端重启后的恢复：进程死于容器/服务端重建，**不是**服务的崩溃 ──
    // 该拉起（用户要的就是"停了也能自己回来"），但不该记账（见 bootRecoveredAt 的说明）。
    //
    // ★★ `bootRecoveredAt` 是**一次性**标记，处理完必须立刻清掉（实测血泪）：
    //    早先版本把它当永久标记留在记录里，于是下一次崩溃正常记账后
    //    `lastHandledExitAt` 就与它不再相等，这个分支又命中一次 ——
    //    「恢复分支」与「崩溃分支」交替命中，`crashTimes` 永远在 0↔1 之间打转，
    //    **熔断永不触发**。实测 qbittorrent 被无限重启 26 次而不熔断。
    //    清掉它之后，同一条托管记录的第二次死亡就一定走正常崩溃记账。
    if (run.bootRecoveredAt !== undefined) {
      rs.lastHandledExitAt = run.bootRecoveredAt;
      rs.autoRestarts += 1;
      rs.lastRestartAt = now;
      rs.nextDelayMs = 0;
      // 崩溃窗口一并清掉：上一轮容器重建留下的窗口不该被带进这一轮
      rs.crashTimes = [];
      rs.note = '服务端重启导致进程消失，已恢复拉起（不计入崩溃）';
      this.runtime.patch(svc.name, { respawn: rs, bootRecoveredAt: undefined });
      return { kind: 'restart', delayMs: 0, crashCount: 0, reason: rs.note, fromBoot: true };
    }

    // ── 熔断冷却结束 → **主动**重试一次，这是一条独立的动作，不受下面的去重闸门约束 ──
    //
    // ★ 实测踩过：这里必须"主动性"地重试，不能等"下一次崩溃"。
    //   冷却结束时服务仍是 failed 且 exitAt 没变（它没被拉起来过，哪来的新 exitAt），
    //   所以去重闸门会把它永久挡住 —— 表现为熔断冷却一到期，看护就再也不动了
    //   （实测 18:08:32 冷却到期，之后 40s 零动作，`circuitOpenUntil` 已过期而服务仍躺着）。
    //   清空 crashTimes 是"干净"的含义：这次重试若再崩，从第 1 次数起。
    if (rs.circuitOpenUntil !== undefined) {
      if (now < rs.circuitOpenUntil) return null; // 冷却中
      rs.circuitOpenUntil = undefined;
      rs.crashTimes = [];
      rs.lastHandledExitAt = undefined;
      rs.nextAttemptAt = undefined;
      rs.autoRestarts += 1;
      rs.lastRestartAt = now;
      rs.nextDelayMs = 0;
      rs.note = `熔断冷却结束，第 ${rs.autoRestarts} 次自动重启（计数已重置）`;
      this.runtime.patch(svc.name, { respawn: rs });
      return { kind: 'restart', delayMs: 0, crashCount: 1, reason: rs.note, afterCircuit: true };
    }

    // 同一个失败只许记一次崩溃。
    // `buildRunView` 负责把死掉的 PID 改判成 failed, 但它不知道"这个失败有没有被看护处理过";
    // 5s 的 tick 会把同一份 failed 反复送进这里, 没有这道闸门就会在 3 个 tick 内自己把自己熔断。
    const exitAt = run.exitAt ?? now;
    if (rs.lastHandledExitAt !== undefined && exitAt <= rs.lastHandledExitAt) return null;
    if (rs.nextAttemptAt !== undefined && now < rs.nextAttemptAt) return null; // 退避未到

    rs.lastHandledExitAt = exitAt;
    rs.crashTimes = rs.crashTimes.filter((t) => now - t < CRASH_WINDOW_MS).slice(-CRASH_TIMES_MAX);
    rs.crashTimes.push(now);
    const crashCount = rs.crashTimes.length;

    if (crashCount >= CRASH_THRESHOLD) {
      // 连续熔断：只要期间没有"稳定运行满一个恢复窗口"，就一直累加（见 AUTO_DISABLE_CIRCUITS）。
      rs.circuitOpenCount += 1;
      if (rs.firstCircuitOpenAt === undefined) rs.firstCircuitOpenAt = now;

      // ★ 2026-10-05：基建级服务**不走**"自动停用"这条死路。
      //
      // 普通服务连崩到阈值后停用看护是合理的：反正没人用，别再刷屏。
      // 但基建服务（出口代理 / 浏览器服务）停用了就是**永久躺平** ——
      // 实测 hx-pxy 因此躺了整整一下午：连崩 3 次 → 熔断 → 冷却 → 再崩 → 自动停用，
      // 之后看护再也不看它一眼，而它上面挂着 gh-pool / ps-pool / 所有注册链路。
      // 用户的原话是「除非用户手动关闭，否则永远都应该存在」。
      //
      // 所以 critical 服务的熔断是**带退避的冷却**，不是放弃：
      // 每次熔断把退避拉长一档（30s→1m→2m→5m 封顶），冷却到点就再试一次。
      const fatal = canAutoDisable(svc) && rs.circuitOpenCount >= AUTO_DISABLE_CIRCUITS;
      const backoff = criticalBackoffMs(rs.circuitOpenCount);
      const until = fatal ? null : now + (svc.critical === true ? backoff : CIRCUIT_COOLDOWN_MS);
      rs.circuitOpenUntil = until ?? undefined;
      rs.nextDelayMs = 0;
      rs.nextAttemptAt = until ?? undefined;
      if (fatal) {
        rs.disabledAt = now;
        rs.enabled = false;
        rs.disabledReason =
          `连续第 ${rs.circuitOpenCount} 次熔断（期间未恢复），看护已自动停用` +
          `；上次熔断于 ${new Date(rs.firstCircuitOpenAt).toLocaleTimeString('zh-CN', { hour12: false })}`;
        rs.note = rs.disabledReason;
      } else if (svc.critical === true) {
        // 措辞必须说清"还在等、还会再试"—— 面板上看到这条的人正在等它回来，
        // 说成"已熔断"会让他以为需要自己去点启动。
        rs.note =
          `基建服务：${CRASH_WINDOW_MS / 1000}s 内连崩 ${crashCount} 次，退避 ${Math.round(backoff / 1000)}s 后重试` +
          `（第 ${rs.circuitOpenCount} 次熔断，不会自动停用）`;
      } else {
        rs.note = `${CRASH_WINDOW_MS / 1000}s 内连崩 ${crashCount} 次，熔断 ${CIRCUIT_COOLDOWN_MS / 1000}s（连续第 ${rs.circuitOpenCount} 次）`;
      }
      this.runtime.patch(svc.name, { respawn: rs });
      return {
        kind: 'circuit-open',
        until,
        crashCount,
        fatal,
        reason: rs.note ?? '熔断',
      };
    }

    const delayMs = RESTART_DELAYS_MS[Math.min(crashCount - 1, RESTART_DELAYS_MS.length - 1)] ?? 0;
    rs.autoRestarts += 1;
    rs.lastRestartAt = now;
    rs.nextDelayMs = delayMs;
    // 退避由**看护循环**执行（watchdog 定时器），这里只记"最早什么时候能动"。
    // 不用 setTimeout：定时器会与"用户手动停止"抢进程, 而手动动作会 reset() 清掉 nextAttemptAt。
    rs.nextAttemptAt = delayMs > 0 ? now + delayMs : undefined;
    rs.note = `第 ${rs.autoRestarts} 次自动重启（${delayMs}ms 后）`;
    this.runtime.patch(svc.name, { respawn: rs });
    return { kind: 'restart', delayMs, crashCount, reason: rs.note };
  }

  /**
   * 观测到服务**在稳定运行**时调用：连续熔断满 `RECOVERY_STABLE_MS` 即视为已恢复，
   * 把熔断计数清零并**就地落盘**。返回被清零前的计数（0 表示本次没有复位），
   * 调用方据此决定要不要记一条事件 —— 判定与写盘都在这里，调用方不做"先读后写"。
   *
   * 为什么复位逻辑放在 supervisor：它是判据的一半（evaluate 负责累加，这里负责复位），
   * 两者口径必须能互相对照；散在循环里就会出现"累加条件改了、复位条件没跟着改"。
   */
  observeRunning(run: ManagedRunSnapshot | undefined, running: boolean): number {
    if (!running || !run) return 0;
    const rs = respawnOfRun(run);
    if (!rs || rs.circuitOpenCount === 0) return 0;
    const stableMs = Date.now() - (run.startedAt ?? Date.now());
    if (stableMs < RECOVERY_STABLE_MS) return 0;
    const prev = rs.circuitOpenCount;
    this.runtime.patch(run.name as string, {
      respawn: {
        ...rs,
        circuitOpenCount: 0,
        firstCircuitOpenAt: undefined,
        note: `已稳定运行 ${Math.round(stableMs / 1000)}s（≥ ${RECOVERY_STABLE_MS / 1000}s），连续熔断计数已清零`,
      },
    });
    return prev;
  }

  /** 总览：所有纳管服务的看护概览（面板运维页用） */
  overview(names: { name: string; startCommand?: string; workdir?: string }[]): OpsWatchdogItem[] {
    return names.map((svc) => {
      const run = this.runtime.get(svc.name);
      const rs = respawnOfRun(run);
      const managed = Boolean(run);
      const configurable = Boolean(svc.startCommand?.trim()) && Boolean(svc.workdir?.trim());
      return {
        name: svc.name,
        managed,
        configurable,
        enabled: Boolean(rs?.enabled),
        autoRestarts: rs?.autoRestarts ?? 0,
        lastRestartAt: rs?.lastRestartAt ?? null,
        circuitOpenUntil: rs?.circuitOpenUntil ?? null,
        circuitOpenCount: rs?.circuitOpenCount ?? 0,
        crashCountInWindow: (rs?.crashTimes ?? []).filter((t) => Date.now() - t < CRASH_WINDOW_MS).length,
        disabledAt: rs?.disabledAt ?? null,
        disabledReason: rs?.disabledReason,
        note: rs?.note,
      };
    });
  }
}

/** 看护总览的一行 */
export interface OpsWatchdogItem {
  name: string;
  /** 有托管记录（面板启动过）—— 只有这种才可能被看护 */
  managed: boolean;
  /** 配了 startCommand + workdir，具备被拉起的条件 */
  configurable: boolean;
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt: number | null;
  circuitOpenUntil: number | null;
  circuitOpenCount: number;
  crashCountInWindow: number;
  disabledAt: number | null;
  disabledReason?: string;
  note?: string;
}

/** 判断一个服务此刻是否处于熔断冷却中（面板徽章用） */
export function isCircuitOpen(item: OpsWatchdogItem): boolean {
  return item.circuitOpenUntil !== null && item.circuitOpenUntil > Date.now();
}

/** 看护总览的汇总数字（面板头部用） */
export function summarizeWatchdog(items: OpsWatchdogItem[]): {
  watched: number;
  armed: number;
  restarting: number;
  circuitOpen: number;
  disabled: number;
  totalAutoRestarts: number;
} {
  return {
    watched: items.filter((i) => i.managed && i.configurable).length,
    armed: items.filter((i) => i.enabled).length,
    restarting: items.filter((i) => i.crashCountInWindow > 0 && i.enabled && !i.disabledAt).length,
    circuitOpen: items.filter(isCircuitOpen).length,
    disabled: items.filter((i) => i.disabledAt !== null).length,
    totalAutoRestarts: items.reduce((n, i) => n + i.autoRestarts, 0),
  };
}
