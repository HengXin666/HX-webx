/**
 * The one owner that brings services up: the boot pass starts pinned services, the 5s loop restarts
 * crashed managed runs as supervisor.ts decides, and every lifecycle action lands in the event log.
 * Restart delays are slept inside the tick, not scheduled, so a stop pressed meanwhile always wins.
 * A service under a planned operation is skipped, and a foreign port holder pauses restarts instead of tripping the circuit.
 * See .agents/notes/implemented/feature/2026-12-10-pinned-one-owner.md and
 * .agents/notes/implemented/feature/2026-12-19-graceful-release.md
 */
import type { EventStore, OpsEventLevel } from './events.js';
import type { HealthMonitor } from './health.js';
import type { Notifier } from './notify.js';
import type { NotifyHub } from './notifyHub.js';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import { PortConflictError, ServiceError, type LaunchVia, type OpsHooks, type ServiceControl } from './serviceControl.js';
import { declaredPorts, foreignHolders, type PortHolder } from './portGuard.js';
import { describeHolders } from './serviceError.js';
import {
  CIRCUIT_COOLDOWN_MS,
  CRASH_THRESHOLD,
  CRASH_WINDOW_MS,
  Supervisor,
  adoptedRespawn,
  respawnOfRun,
  summarizeWatchdog,
  type OpsWatchdogItem,
} from './supervisor.js';
import type { RegisteredService } from './types.js';
import { checkHealth } from './processUtils.js';

export const WATCHDOG_INTERVAL_MS = 5_000;
/** Lets the host finish its own boot units before pinned services grab their ports */
const BOOT_DELAY_MS = Number(process.env.HX_WEBX_BOOT_DELAY_MS ?? 5_000);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface WatchdogDeps {
  registry: Registry;
  runtime: RuntimeStore;
  control: ServiceControl;
  events: EventStore;
  notifier: Notifier;
  hub: NotifyHub;
  health: HealthMonitor;
}

export interface BootResult {
  at: number;
  pinned: string[];
  started: string[];
  skipped: { name: string; reason: string }[];
  failed: { name: string; reason: string }[];
}

export class Watchdog implements OpsHooks {
  readonly supervisor: Supervisor;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private readonly enabled = (process.env.HX_WEBX_WATCHDOG ?? '1') !== 'false';
  private readonly bootEnabled = (process.env.HX_WEBX_AUTOSTART ?? '1') !== 'false';
  lastBoot: BootResult | null = null;

  constructor(private deps: WatchdogDeps) {
    this.supervisor = new Supervisor(deps.runtime);
  }

  start(): { enabled: boolean; summary: ReturnType<typeof summarizeWatchdog> } {
    const summary = summarizeWatchdog(this.overview());
    this.deps.events.append({
      level: summary.disabled > 0 ? 'warn' : 'info',
      type: this.enabled ? 'watchdog.started' : 'watchdog.disabled',
      message: this.enabled
        ? `崩溃看护已启动（窗口 ${CRASH_WINDOW_MS / 1000}s / 阈值 ${CRASH_THRESHOLD} 次 / 熔断 ${CIRCUIT_COOLDOWN_MS / 1000}s）`
        : '崩溃看护已关闭（HX_WEBX_WATCHDOG=false）',
      detail: { intervalMs: WATCHDOG_INTERVAL_MS, watched: summary.watched, circuitOpen: summary.circuitOpen, autoDisabled: summary.disabled },
    });
    if (this.enabled) {
      this.timer = setInterval(() => void this.tick('interval'), WATCHDOG_INTERVAL_MS);
      this.timer.unref();
    }
    if (this.bootEnabled) setTimeout(() => void this.bootPinned(), BOOT_DELAY_MS).unref();
    return { enabled: this.enabled, summary };
  }

  /** Starts every pinned service that is not already up, all at once; anything already listening is left alone */
  async bootPinned(): Promise<BootResult> {
    const at = Date.now();
    const pinned = this.deps.registry.list().filter((s) => s.pinned === true);
    this.deps.events.append({
      level: 'info',
      type: 'boot.started',
      message: pinned.length > 0 ? `开机拉起常驻服务: ${pinned.map((s) => s.name).join(', ')}` : '没有常驻服务需要拉起',
      detail: { pinned: pinned.map((s) => s.name).join(',') },
    });
    const result: BootResult = { at, pinned: pinned.map((s) => s.name), started: [], skipped: [], failed: [] };
    await Promise.all(
      pinned.map(async (svc) => {
        const online = await checkHealth(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', 2000);
        const view = this.deps.control.buildRunView(svc, online, { withLog: false });
        if (view.state === 'running' || view.state === 'degraded') return void result.skipped.push({ name: svc.name, reason: '已在运行' });
        if (online) return void result.skipped.push({ name: svc.name, reason: `端口 ${svc.port} 已有服务在应答` });
        try {
          await this.deps.control.start(svc, { via: 'boot' });
          result.started.push(svc.name);
        } catch (err) {
          result.failed.push({ name: svc.name, reason: (err as Error).message.split('\n')[0] ?? '启动失败' });
        }
      }),
    );
    this.lastBoot = result;
    const failed = result.failed.length > 0;
    this.deps.events.append({
      level: failed ? 'warn' : 'info',
      type: 'boot.finished',
      message: `开机拉起: 启动 ${result.started.length} 个, 跳过 ${result.skipped.length} 个, 失败 ${result.failed.length} 个`,
      detail: {
        started: result.started.join(','),
        skipped: result.skipped.map((s) => s.name).join(','),
        failed: result.failed.map((f) => `${f.name}: ${f.reason}`).join('; '),
        durationMs: Date.now() - at,
      },
    });
    if (failed) {
      // A pinned service that failed here is also retried by the watchdog loop with backoff
      await this.notify('warn', undefined, {
        kind: 'boot.failed',
        title: '开机拉起常驻服务有失败',
        body: result.failed.map((f) => `${f.name}: ${f.reason}`).join('\n'),
        tag: 'hx-webx:boot',
      });
    }
    return result;
  }

  async tick(trigger: 'interval' | 'manual'): Promise<number> {
    if (!this.enabled || this.ticking) return 0;
    this.ticking = true;
    let acted = 0;
    try {
      for (const svc of this.deps.registry.list()) {
        try {
          if (await this.handle(svc)) acted += 1;
        } catch (err) {
          // One bad service must not freeze healing for the rest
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
   * Liveness is the pid, a syscall, so the loop stays cheap. A pinned daemonized run has no pid,
   * so it alone gets a port probe; a dead port turns it into a crash the supervisor can count
   */
  private async handle(svc: RegisteredService): Promise<boolean> {
    const run = this.deps.runtime.get(svc.name);
    if (!run) return false;
    if (this.deps.control.ops.get(svc.name)) return false;
    if (run.daemonized && svc.pinned !== true) return false;

    let view = this.deps.control.buildRunView(svc, this.deps.health.get(svc.name).online, { withLog: false });
    if (svc.pinned === true && run.daemonized && !run.stopRequested && run.state === 'running') {
      const online = await checkHealth(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', 1500);
      if (!online) this.deps.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
      view = this.deps.control.buildRunView(svc, online, { withLog: false });
    }

    if (view.state === 'running') {
      const rs = respawnOfRun(run);
      if (!rs?.seenRunning) {
        this.deps.runtime.patch(svc.name, { respawn: { ...(rs ?? adoptedRespawn()), seenRunning: true } });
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

    if (view.state === 'failed' && (await this.portGate(svc))) return true;

    const action = this.supervisor.evaluate({ service: svc, view });
    if (!action) return false;
    if (action.kind === 'circuit-open') {
      await this.emitCircuit(svc, action.fatal, action.crashCount, action.reason, action.until);
      return true;
    }

    if (action.afterCircuit) {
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
    // Re-read right before acting: a stop or start pressed since the view was read wins
    const fresh = this.deps.runtime.get(svc.name);
    if (!fresh || fresh.stopRequested || fresh.state === 'running') return true;
    await this.restart(svc, action.crashCount);
    return true;
  }

  /** True while a foreign process holds a declared port: the exit is not counted and no restart is tried */
  private async portGate(svc: RegisteredService): Promise<boolean> {
    const run = this.deps.runtime.get(svc.name);
    const rs = respawnOfRun(run);
    if (!run || run.stopRequested || !rs?.enabled || !rs.seenRunning || !svc.startCommand?.trim()) return false;
    if (rs.disabledAt !== undefined && svc.pinned !== true) return false;
    if (rs.portBlocked && Date.now() < rs.portBlocked.nextCheckAt) return true;
    const holders = await foreignHolders(declaredPorts(svc));
    if (holders.length > 0) {
      await this.onPortBlocked(svc, holders);
      return true;
    }
    const ended = this.supervisor.clearPortBlocked(svc.name);
    if (ended) {
      this.deps.events.append({
        level: 'info',
        type: 'service.port_freed',
        service: svc.name,
        message: `${svc.name} 的端口已释放, 恢复自动重启`,
        detail: { blockedSec: Math.round((Date.now() - ended.since) / 1000), attempts: ended.attempts },
      });
    }
    return false;
  }

  /** One event and one notification per episode; later checks only move the backoff */
  private async onPortBlocked(svc: RegisteredService, holders: PortHolder[]): Promise<void> {
    const desc = describeHolders(holders);
    const { first, nextCheckAt } = this.supervisor.markPortBlocked(svc.name, desc);
    if (!first) return;
    this.deps.events.append({
      level: 'warn',
      type: 'service.port_blocked',
      service: svc.name,
      message: `${svc.name} 的端口被其它进程占用, 暂停自动重启 (不计崩溃): ${desc}`,
      detail: { holders: desc, pids: holders.map((h) => h.pid).join(','), nextCheckInSec: Math.round((nextCheckAt - Date.now()) / 1000) },
    });
    await this.notify('warn', svc.name, {
      kind: 'service.port_blocked',
      title: `端口被占用：${svc.name}`,
      body: `${desc}\n释放端口后看护会自动拉起它`,
      tag: `hx-webx:port:${svc.name}`,
    });
  }

  private async restart(svc: RegisteredService, crashCount: number): Promise<void> {
    try {
      const r = await this.deps.control.start(svc, { via: 'watchdog' });
      await this.notify('info', svc.name, {
        kind: 'service.restarted',
        title: `服务已自动重启：${svc.name}`,
        body: `崩溃 ${crashCount} 次后由看护拉起（PID ${r.pid}，端口 ${svc.port}${r.online ? ` 已就绪 ${r.readyMs ?? '?'}ms` : ' 仍未就绪'}）`,
        tag: `hx-webx:restart:${svc.name}`,
      });
    } catch (err) {
      if (err instanceof PortConflictError) return void (await this.onPortBlocked(svc, err.holders));
      // onStartFailed already logged it. A 409 means another start is in flight, not a crash.
      // Otherwise refresh exitAt so the next tick counts this as a new crash; stopRequested is never touched
      if (err instanceof ServiceError && err.status === 409) return;
      this.deps.runtime.patch(svc.name, { state: 'failed', pid: null, exitAt: Date.now() });
    }
  }

  private async emitCircuit(svc: RegisteredService, fatal: boolean, crashCount: number, reason: string, until: number | null): Promise<void> {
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
      kind: fatal ? 'service.auto_disabled' : 'service.circuit_open',
      title: fatal ? `已熔断并停用看护：${svc.name}` : `服务连崩已熔断：${svc.name}`,
      body: fatal
        ? `连崩 ${crashCount} 次后连续熔断，看护已自动停用，不会继续重启。请修复后手动启动。`
        : `连崩 ${crashCount} 次，已停止自动重启 ${cooldownSec}s；冷却后会再试一次。`,
      tag: `hx-webx:circuit:${svc.name}`,
    });
  }

  async notify(level: OpsEventLevel, service: string | undefined, req: { kind: string; title: string; body: string; tag: string }): Promise<void> {
    await this.deps.hub.dispatch({ ...req, level, service });
  }

  onLaunchAttempt(name: string, via: LaunchVia): void {
    if (via === 'watchdog') return;
    const why = { panel: '面板手动启动', boot: '开机拉起', restart: '计划重启', release: '发布' }[via];
    this.supervisor.reset(name, `${why}，看护计数已清零`);
  }

  onLaunched(name: string, via: LaunchVia): void {
    const run = this.deps.runtime.get(name);
    if (via === 'watchdog') {
      this.deps.runtime.patch(name, { respawn: { ...(respawnOfRun(run) ?? adoptedRespawn()), nextDelayMs: 0 } });
    }
    const by = {
      watchdog: '已由看护自动重启',
      boot: '已在开机时拉起（常驻）',
      panel: '已由面板启动',
      restart: '已计划重启',
      release: '已由发布流程启动',
    }[via];
    this.deps.events.append({ level: 'info', type: 'service.started', service: name, message: `${name} ${by}`, detail: { via, pid: run?.pid ?? null } });
  }

  onStartFailed(name: string, via: LaunchVia, reason: string): void {
    const what = { watchdog: '自动重启失败', boot: '开机拉起失败', panel: '启动失败', restart: '计划重启失败', release: '发布启动失败' }[via];
    this.deps.events.append({ level: 'error', type: 'service.start_failed', service: name, message: `${name} ${what}: ${reason}`, detail: { via } });
  }

  onStopped(name: string, signal: string, message: string): void {
    this.supervisor.reset(name, '手动停止，看护计数已清零');
    this.deps.events.append({ level: 'info', type: 'service.stopped', service: name, message: `${name} 已被停止（${signal}）: ${message}`, detail: { signal } });
  }

  onKilled(name: string, signal: string, pids: number[]): void {
    this.supervisor.reset(name, '手动杀死，看护计数已清零');
    this.deps.events.append({
      level: 'warn',
      type: 'service.killed',
      service: name,
      message: `${name} 已被${signal === 'SIGKILL' ? '强制杀死' : '终止'}（${signal}），注册项保留`,
      detail: { signal, pids: pids.join(',') },
    });
  }

  overview(): OpsWatchdogItem[] {
    return this.supervisor.overview(this.deps.registry.list());
  }

  async testNotify(): Promise<{ ok: boolean; reason?: string; source?: string }> {
    const before = this.deps.notifier.availability();
    if (!before.available) return { ok: false, reason: before.reason };
    const result = await this.deps.notifier.send({
      title: 'HX-WebX 通知通道自检',
      body: `通道可用（来源进程 ${before.source}）。收到这条说明服务崩溃时你能被及时叫醒。`,
      urgency: 'low',
      tag: 'hx-webx:selftest',
    });
    return result.ok ? { ok: true, source: before.source } : { ok: false, reason: result.reason, source: before.source };
  }
}
