/**
 * Crash decisions: should a dead managed process come back. Decides only; watchdog.ts acts.
 * Boundaries: only runs the panel started; never what the user stopped; nothing without startCommand.
 * Windows: 3 crashes in 60s trip the circuit for 30s. An unpinned service is given up after 2 trips in
 * a row; a pinned one backs off 30s, 1m, 2m, 5m and keeps trying.
 * A port held by a foreign process is not a crash: restarts wait for it with their own backoff.
 * See .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md,
 * .agents/notes/implemented/feature/2026-12-10-pinned-one-owner.md and
 * .agents/notes/implemented/feature/2026-12-19-graceful-release.md
 */
import type { RuntimeStore } from './runtime.js';
import type { RegisteredService, RespawnState, RunView } from './types.js';

export const CRASH_WINDOW_MS = 60_000;
export const CRASH_THRESHOLD = 3;
/** Restart delay for the 1st and 2nd crash inside the window */
export const RESTART_DELAYS_MS = [0, 2_000] as const;
export const CIRCUIT_COOLDOWN_MS = 30_000;
/** Trips in a row, without a stable run between them, before an unpinned service is given up */
export const AUTO_DISABLE_CIRCUITS = 2;
/** Pinned backoff by trip count, capped at the last step */
export const PINNED_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;
/** Running this long clears the trip count */
export const RECOVERY_STABLE_MS = 60_000;
const CRASH_TIMES_MAX = 12;
/** Recheck delay while a declared port is held by a foreign process, by attempt, capped at the last step */
export const PORT_BLOCKED_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000] as const;

export function canAutoDisable(svc: RegisteredService): boolean {
  return svc.pinned !== true;
}

export function pinnedBackoffMs(circuitOpenCount: number): number {
  const i = Math.max(0, circuitOpenCount - 1);
  return PINNED_BACKOFF_MS[Math.min(i, PINNED_BACKOFF_MS.length - 1)]!;
}

export function defaultRespawn(): RespawnState {
  return { enabled: false, autoRestarts: 0, nextDelayMs: 0, circuitOpenCount: 0, crashTimes: [] };
}

/** A record older than supervision is armed but waits until it is seen running */
export function adoptedRespawn(): RespawnState {
  return { ...defaultRespawn(), enabled: true, note: '由旧托管记录纳入看护（等待首次观测）' };
}

/** The one read path for respawn state, so an old record never shows as switched off */
export function respawnOfRun(run: { respawn?: RespawnState } | undefined): RespawnState | undefined {
  if (!run) return undefined;
  return run.respawn ?? adoptedRespawn();
}

export type SupervisorAction =
  | { kind: 'restart'; delayMs: number; crashCount: number; reason: string; afterCircuit?: boolean }
  | { kind: 'circuit-open'; until: number | null; crashCount: number; fatal: boolean; reason: string };

export interface WatchdogTarget {
  service: RegisteredService;
  view: RunView;
}

export interface ManagedRunSnapshot {
  name: string;
  startedAt?: number;
  respawn?: RespawnState;
}

export class Supervisor {
  constructor(private runtime: RuntimeStore) {}

  stateOf(name: string): RespawnState | undefined {
    return respawnOfRun(this.runtime.get(name));
  }

  /**
   * After a user start or stop. A watchdog that gave up is re-armed by the user's next action;
   * the crash history is cleared either way
   */
  reset(name: string, note: string): void {
    const run = this.runtime.get(name);
    if (!run?.respawn) return;
    const wasAutoDisabled = run.respawn.disabledAt !== undefined;
    this.runtime.patch(name, {
      respawn: {
        ...defaultRespawn(),
        enabled: wasAutoDisabled ? true : run.respawn.enabled,
        autoRestarts: run.respawn.autoRestarts,
        seenRunning: run.respawn.seenRunning,
        note: wasAutoDisabled ? `${note}（看护已重新纳入）` : note,
      },
    });
  }

  /** Commits the new respawn state but performs no side effect; null means nothing to do */
  evaluate(target: WatchdogTarget): SupervisorAction | null {
    const { service: svc, view } = target;
    const run = this.runtime.get(svc.name);
    if (!run || run.stopRequested || view.state !== 'failed') return null;

    const rs: RespawnState = { ...(run.respawn ?? adoptedRespawn()) };
    // A pinned service drops a give-up tombstone left from before it was pinned
    if (rs.disabledAt) {
      if (svc.pinned !== true) return null;
      Object.assign(rs, {
        disabledAt: undefined,
        disabledReason: undefined,
        enabled: true,
        crashTimes: [],
        circuitOpenUntil: undefined,
        firstCircuitOpenAt: undefined,
        lastHandledExitAt: undefined,
        nextAttemptAt: undefined,
        note: '常驻服务：撤销历史自动停用，已重新纳入看护',
      });
      this.runtime.patch(svc.name, { respawn: rs });
    }
    if (!svc.startCommand?.trim() || !svc.workdir?.trim()) {
      const note = '缺少启动命令或项目路径，无法看护';
      if (rs.note !== note) this.runtime.patch(svc.name, { respawn: { ...rs, note } });
      return null;
    }
    if (!rs.enabled) return null;
    if (!rs.seenRunning) {
      const note = '未经观测（启动前已退出），不追认重启';
      if (rs.note !== note) this.runtime.patch(svc.name, { respawn: { ...rs, note } });
      return null;
    }

    const now = Date.now();
    // Cooldown over: retry actively; the exit stamp did not move, so the dedupe below would block forever
    if (rs.circuitOpenUntil !== undefined) {
      if (now < rs.circuitOpenUntil) return null;
      Object.assign(rs, { circuitOpenUntil: undefined, crashTimes: [], lastHandledExitAt: undefined, nextAttemptAt: undefined });
      rs.autoRestarts += 1;
      rs.lastRestartAt = now;
      rs.nextDelayMs = 0;
      rs.note = `熔断冷却结束，第 ${rs.autoRestarts} 次自动重启（计数已重置）`;
      this.runtime.patch(svc.name, { respawn: rs });
      return { kind: 'restart', delayMs: 0, crashCount: 1, reason: rs.note, afterCircuit: true };
    }

    // One exit counts once; the 5s tick sees the same failed record again and again
    const exitAt = run.exitAt ?? now;
    if (rs.lastHandledExitAt !== undefined && exitAt <= rs.lastHandledExitAt) return null;
    if (rs.nextAttemptAt !== undefined && now < rs.nextAttemptAt) return null;

    rs.lastHandledExitAt = exitAt;
    rs.crashTimes = rs.crashTimes.filter((t) => now - t < CRASH_WINDOW_MS).slice(-CRASH_TIMES_MAX);
    rs.crashTimes.push(now);
    const crashCount = rs.crashTimes.length;

    if (crashCount >= CRASH_THRESHOLD) {
      rs.circuitOpenCount += 1;
      if (rs.firstCircuitOpenAt === undefined) rs.firstCircuitOpenAt = now;
      const fatal = canAutoDisable(svc) && rs.circuitOpenCount >= AUTO_DISABLE_CIRCUITS;
      const backoff = pinnedBackoffMs(rs.circuitOpenCount);
      const until = fatal ? null : now + (svc.pinned === true ? backoff : CIRCUIT_COOLDOWN_MS);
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
      } else if (svc.pinned === true) {
        rs.note =
          `常驻服务：${CRASH_WINDOW_MS / 1000}s 内连崩 ${crashCount} 次，退避 ${Math.round(backoff / 1000)}s 后重试` +
          `（第 ${rs.circuitOpenCount} 次熔断，不会自动停用）`;
      } else {
        rs.note = `${CRASH_WINDOW_MS / 1000}s 内连崩 ${crashCount} 次，熔断 ${CIRCUIT_COOLDOWN_MS / 1000}s（连续第 ${rs.circuitOpenCount} 次）`;
      }
      this.runtime.patch(svc.name, { respawn: rs });
      return { kind: 'circuit-open', until, crashCount, fatal, reason: rs.note ?? '熔断' };
    }

    const delayMs = RESTART_DELAYS_MS[Math.min(crashCount - 1, RESTART_DELAYS_MS.length - 1)] ?? 0;
    rs.autoRestarts += 1;
    rs.lastRestartAt = now;
    rs.nextDelayMs = delayMs;
    rs.nextAttemptAt = delayMs > 0 ? now + delayMs : undefined;
    rs.note = `第 ${rs.autoRestarts} 次自动重启（${delayMs}ms 后）`;
    this.runtime.patch(svc.name, { respawn: rs });
    return { kind: 'restart', delayMs, crashCount, reason: rs.note };
  }

  /** Records a foreign port holder; first is true only for the attempt that opened the episode */
  markPortBlocked(name: string, holders: string, now = Date.now()): { first: boolean; nextCheckAt: number; attempts: number } {
    const run = this.runtime.get(name);
    const rs: RespawnState = { ...(respawnOfRun(run) ?? adoptedRespawn()) };
    const prev = rs.portBlocked;
    const attempts = (prev?.attempts ?? 0) + 1;
    const delay = PORT_BLOCKED_BACKOFF_MS[Math.min(attempts - 1, PORT_BLOCKED_BACKOFF_MS.length - 1)]!;
    rs.portBlocked = { since: prev?.since ?? now, attempts, nextCheckAt: now + delay, holders };
    rs.note = `端口被占用, ${Math.round(delay / 1000)}s 后再查 (第 ${attempts} 次): ${holders}`;
    if (run) this.runtime.patch(name, { respawn: rs });
    return { first: prev === undefined, nextCheckAt: rs.portBlocked.nextCheckAt, attempts };
  }

  /** Ends a port-blocked episode; returns it when there was one */
  clearPortBlocked(name: string): RespawnState['portBlocked'] {
    const run = this.runtime.get(name);
    const rs = respawnOfRun(run);
    if (!run || !rs?.portBlocked) return undefined;
    this.runtime.patch(name, { respawn: { ...rs, portBlocked: undefined, note: '占用端口的进程已退出, 恢复看护' } });
    return rs.portBlocked;
  }

  /** Clears the trip count once a run stayed up for RECOVERY_STABLE_MS; returns the cleared count */
  observeRunning(run: ManagedRunSnapshot | undefined, running: boolean): number {
    if (!running || !run) return 0;
    const rs = respawnOfRun(run);
    if (!rs || rs.circuitOpenCount === 0) return 0;
    const stableMs = Date.now() - (run.startedAt ?? Date.now());
    if (stableMs < RECOVERY_STABLE_MS) return 0;
    const prev = rs.circuitOpenCount;
    this.runtime.patch(run.name, {
      respawn: {
        ...rs,
        circuitOpenCount: 0,
        firstCircuitOpenAt: undefined,
        note: `已稳定运行 ${Math.round(stableMs / 1000)}s（≥ ${RECOVERY_STABLE_MS / 1000}s），连续熔断计数已清零`,
      },
    });
    return prev;
  }

  overview(services: { name: string; startCommand?: string; workdir?: string }[]): OpsWatchdogItem[] {
    return services.map((svc) => {
      const run = this.runtime.get(svc.name);
      const rs = respawnOfRun(run);
      return {
        name: svc.name,
        managed: Boolean(run),
        configurable: Boolean(svc.startCommand?.trim()) && Boolean(svc.workdir?.trim()),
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

export interface OpsWatchdogItem {
  name: string;
  managed: boolean;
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

export function isCircuitOpen(item: OpsWatchdogItem): boolean {
  return item.circuitOpenUntil !== null && item.circuitOpenUntil > Date.now();
}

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
