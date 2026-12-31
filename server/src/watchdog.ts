/**
 * The one owner that brings services up: the boot pass starts pinned services, the 5s loop restarts
 * crashed managed runs as supervisor.ts decides, and every lifecycle action lands in the event log.
 * A run in an hx-app-svc-*.service is restarted by systemd first; each tick follows it to its new MainPID and
 * only a unit systemd gave up on reaches the supervisor (serviceUnits.ts).
 * Restart delays are slept inside the tick, not scheduled, so a stop pressed meanwhile always wins.
 * See .agents/notes/implemented/feature/2026-12-10-pinned-one-owner.md
 */
import type { EventStore, OpsEventLevel } from './events.js';
import type { HealthMonitor } from './health.js';
import type { Notifier } from './notify.js';
import type { NotifyHub } from './notifyHub.js';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import { ServiceError, type LaunchVia, type OpsHooks, type ServiceControl } from './serviceControl.js';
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
import type { UnitSync } from './serviceUnits.js';
import { checkHealth } from './processUtils.js';
import { escapeEnabled, waitForUserBus } from './cgroup.js';

export const WATCHDOG_INTERVAL_MS = 5_000;
/** Lets the host finish its own boot units before pinned services grab their ports */
const BOOT_DELAY_MS = Number(process.env.HX_WEBX_BOOT_DELAY_MS ?? 5_000);
/** A pinned start before the host user bus exists cannot leave the container cgroup */
const BUS_WAIT_MS = Number(process.env.HX_WEBX_BUS_WAIT_MS ?? 60_000);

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
    // On timeout the starts go ahead anyway and come out marked trapped
    const bus = pinned.length > 0 && escapeEnabled() && this.deps.control.host.mode !== 'unavailable'
      ? await waitForUserBus(this.deps.control.host, BUS_WAIT_MS)
      : null;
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
        busReady: bus?.ready ?? null,
        busWaitMs: bus?.waitedMs ?? null,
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
      const synced = await this.syncUnits();
      for (const svc of this.deps.registry.list()) {
        try {
          if (synced.get(svc.name)?.kind === 'restarting') continue;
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

  /** Moves unit runs to what systemd did since the last pass and logs it; runs at boot before adoption too */
  async syncUnits(): Promise<Map<string, UnitSync>> {
    let synced: Map<string, UnitSync>;
    try {
      synced = await this.deps.control.syncUnits();
    } catch (err) {
      this.deps.events.append({ level: 'warn', type: 'watchdog.error', message: `读取服务 unit 状态失败: ${(err as Error).message}` });
      return new Map();
    }
    for (const [name, s] of synced) {
      if (s.kind === 'restarted') {
        const unit = this.deps.runtime.get(name)?.unit ?? '';
        this.deps.events.append({
          level: 'warn',
          type: 'service.systemd_restarted',
          service: name,
          message: `${name} 崩溃后已由 systemd 拉起（${unit}, PID ${s.prevPid ?? '?'} → ${s.pid}, 累计 ${s.nRestarts} 次）`,
          detail: { unit, pid: s.pid, prevPid: s.prevPid, nRestarts: s.nRestarts },
        });
        await this.notify('info', name, {
          kind: 'service.restarted',
          title: `服务已自动重启：${name}`,
          body: `崩溃后由 systemd 拉起（PID ${s.pid}, ${unit} 累计重启 ${s.nRestarts} 次）`,
          tag: `hx-webx:restart:${name}`,
        });
      } else if (s.kind === 'gave-up') {
        this.deps.events.append({
          level: 'error',
          type: 'service.systemd_gave_up',
          service: name,
          message: `${name} 连续崩溃, systemd 达到启动次数上限后放弃（重启 ${s.nRestarts} 次, ${s.result}）; 交给看护的熔断处理`,
          detail: { nRestarts: s.nRestarts, result: s.result },
        });
      }
    }
    return synced;
  }

  /**
   * Liveness is the pid, a syscall, so the loop stays cheap. A pinned daemonized run has no pid,
   * so it alone gets a port probe; a dead port turns it into a crash the supervisor can count
   */
  private async handle(svc: RegisteredService): Promise<boolean> {
    const run = this.deps.runtime.get(svc.name);
    if (!run) return false;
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
    this.supervisor.reset(name, via === 'panel' ? '面板手动启动，看护计数已清零' : '开机拉起，看护计数已清零');
  }

  onLaunched(name: string, via: LaunchVia): void {
    const run = this.deps.runtime.get(name);
    if (via === 'watchdog') {
      this.deps.runtime.patch(name, { respawn: { ...(respawnOfRun(run) ?? adoptedRespawn()), nextDelayMs: 0 } });
    }
    const by = via === 'watchdog' ? '已由看护自动重启' : via === 'boot' ? '已在开机时拉起（常驻）' : '已由面板启动';
    this.deps.events.append({ level: 'info', type: 'service.started', service: name, message: `${name} ${by}`, detail: { via, pid: run?.pid ?? null } });
  }

  onStartFailed(name: string, via: LaunchVia, reason: string): void {
    const what = via === 'watchdog' ? '自动重启失败' : via === 'boot' ? '开机拉起失败' : '启动失败';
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

  onCgroupTrapped(name: string, path: string, reason: string): void {
    this.deps.events.append({
      level: 'warn',
      type: 'service.cgroup_trapped',
      service: name,
      message: `${name} 没能脱离面板容器的 cgroup, 面板重启或重建时它会被一起杀掉（${reason}）`,
      // The path is read inside the panel's cgroup namespace, so `/` means the panel's own cgroup
      detail: { path, relativeTo: 'panel cgroup', reason },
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
