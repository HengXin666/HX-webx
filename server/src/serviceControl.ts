/**
 * Start, stop, kill and logs of one service; routes only map HTTP, launcher.ts talks to the OS.
 * Rules: a start is ready only once the port answers; nothing is guessed without startCommand and
 * workdir; stop only touches the process group the panel started.
 * See .agents/notes/implemented/feature/2026-09-14-panel-launch-services.md
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import { detectHostContext, hostPath, readLogTail, scopeUnit, shellWrapper, spawnService, terminateGroup, type HostContext } from './launcher.js';
import type { UnitDriver } from './apps/units.js';
import { serviceUnit } from './apps/types.js';
import { findProcessOnPort, isProcessAlive, killProcess, waitForPortReady } from './processUtils.js';
import { DEFAULT_KILL_CHECK_MS, DEFAULT_READY_TIMEOUT_MS, DEFAULT_STOP_GRACE_MS, serviceEnv } from './deployFields.js';
import { runHostCommand, waitForExit } from './hostExec.js';
import { defaultRespawn, respawnOfRun } from './supervisor.js';
import { buildRunView } from './runView.js';
import { probeCgroup, trapReason } from './cgroup.js';
import { syncUnitRuns, type UnitSync } from './serviceUnits.js';
import type { CgroupPlacement, KillByPortResult, KillResult, LaunchResult, LogResult, ManagedRun, RegisteredService, RunView, StopResult } from './types.js';

/** systemd's delay before restarting a crashed service unit */
export const SERVICE_RESTART_SEC = 2;

/** preStart is a build step, so it gets minutes rather than the start window */
export const PRESTART_TIMEOUT_MS = 10 * 60_000;

/** Who started it: a watchdog restart keeps the crash count, a user or boot start clears it */
export type LaunchVia = 'panel' | 'boot' | 'watchdog';

/** Lifecycle hooks implemented by watchdog.ts; declared here so the dependency stays one way */
export interface OpsHooks {
  /** Fires before spawn: pressing start is the intent, whether or not it then succeeds */
  onLaunchAttempt(name: string, via: LaunchVia): void;
  onLaunched(name: string, via: LaunchVia): void;
  onStartFailed(name: string, via: LaunchVia, reason: string): void;
  onStopped(name: string, signal: string, message: string): void;
  onKilled(name: string, signal: string, pids: number[], unregistered: boolean): void;
  onCgroupTrapped?(name: string, path: string, reason: string): void;
}

export interface StartOptions {
  via?: LaunchVia;
  /** Redeploy already ran preStart before stopping the old instance */
  skipPreStart?: boolean;
}

export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export interface ServiceControlOptions {
  killEnabled: boolean;
  dataDir: string;
  hooks?: OpsHooks;
}

export class ServiceControl {
  readonly host: HostContext;
  /** One start in flight per service: a panel start racing a watchdog restart would bind the port twice */
  private starting = new Set<string>();
  /** systemd --user, when reachable: new starts go to hx-app-svc-*.service instead of an hxwebx-*.scope */
  private units: UnitDriver | null = null;
  private syncing: Promise<Map<string, UnitSync>> | null = null;
  private bootSynced = false;

  constructor(
    private registry: Registry,
    private runtime: RuntimeStore,
    private opts: ServiceControlOptions,
  ) {
    this.host = detectHostContext();
  }

  /** Setter instead of a constructor argument: the watchdog needs this object first */
  setHooks(hooks: OpsHooks): void {
    this.opts.hooks = hooks;
  }

  /**
   * Runs started before this keep their hxwebx-*.scope and are adopted by pid; each moves to its unit the
   * next time it starts, so no running service is interrupted by the switch.
   * See .agents/notes/implemented/feature/2027-01-01-lossless-webx-upgrade.md
   */
  setUnitDriver(driver: UnitDriver | null): void {
    this.units = driver;
  }

  /**
   * Reads every unit run's state from systemd (one call, shared by concurrent callers). Empty when systemd is
   * out of reach; the first pass that reaches it is the boot reconcile for unit runs
   */
  syncUnits(): Promise<Map<string, UnitSync>> {
    this.syncing ??= (async () => {
      const driver = this.units;
      if (!driver || !this.runtime.list().some(([, r]) => r.unit)) return new Map<string, UnitSync>();
      if (!(await driver.probe()).available) return new Map<string, UnitSync>();
      const out = await syncUnitRuns(this.runtime, driver, !this.bootSynced);
      this.bootSynced = true;
      return out;
    })().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  logFileFor(name: string): string {
    return join(this.opts.dataDir, 'logs', `${name}.log`);
  }

  private isAlive(run: ManagedRun): boolean {
    if (run.state !== 'running') return false;
    if (run.daemonized) return true;
    if (run.pid === null) return false;
    return isProcessAlive(run.pid);
  }

  buildRunView(svc: RegisteredService, probedOnline: boolean, opts: { withLog?: boolean } = {}): RunView {
    return buildRunView(
      { runtime: this.runtime, host: this.host, killEnabled: this.opts.killEnabled, logFileFor: (n) => this.logFileFor(n) },
      svc,
      probedOnline,
      opts,
    );
  }

  async start(svc: RegisteredService, opts: StartOptions = {}): Promise<LaunchResult> {
    if (this.starting.has(svc.name)) {
      throw new ServiceError(409, `服务 ${svc.name} 正在启动中（另一次启动尚未结束），请稍候`);
    }
    this.starting.add(svc.name);
    try {
      return await this.startImpl(svc, opts);
    } finally {
      this.starting.delete(svc.name);
    }
  }

  private async startImpl(svc: RegisteredService, opts: StartOptions): Promise<LaunchResult> {
    const via = opts.via ?? 'panel';
    if (!this.opts.killEnabled) throw new ServiceError(403, '服务端已禁用启动功能（KILL_ENABLED=false）');
    if (this.host.mode === 'unavailable') throw new ServiceError(503, this.host.reason ?? '当前环境无法从面板启动服务');
    if (!svc.startCommand?.trim()) throw new ServiceError(400, `服务 ${svc.name} 未配置启动命令（startCommand），无法启动`);
    if (!svc.workdir?.trim()) throw new ServiceError(400, `服务 ${svc.name} 未配置项目路径（workdir），无法确定在哪启动`);
    if (!existsSync(hostPath(this.host, svc.workdir))) throw new ServiceError(400, `项目路径不存在: ${svc.workdir}`);

    const prev = this.runtime.get(svc.name);
    // A daemonized record has no pid to check; the port gate below decides for it
    if (prev && !prev.daemonized && this.isAlive(prev)) {
      throw new ServiceError(409, `服务已在运行（PID ${prev.pid ?? '未知'}），无需重复启动`);
    }
    const holders = await findProcessOnPort(svc.port);
    if (holders.length > 0) {
      const desc = holders.map((p) => `PID ${p.pid}${p.command ? ` (${p.command})` : ''}`).join(', ');
      throw new ServiceError(409, `端口 ${svc.port} 已被占用：${desc}；请先释放端口或改用其它端口`);
    }

    this.opts.hooks?.onLaunchAttempt(svc.name, via);

    const logFile = this.logFileFor(svc.name);
    // Crash restarts skip preStart: the code did not change, and a long build would hold the watchdog tick
    if (svc.preStart && !opts.skipPreStart && via !== 'watchdog') await this.runPreStart(svc, via, logFile);
    const readyTimeoutMs = svc.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    let outcome: { pid: number; pgid: number | null; mode: string; unit?: string };
    try {
      outcome = (await this.startUnit(svc)) ?? {
        ...spawnService(this.host, {
          workdir: svc.workdir,
          command: svc.startCommand,
          logFile,
          env: serviceEnv(svc),
          unit: scopeUnit(svc.name),
        }),
      };
    } catch (err) {
      throw new ServiceError(500, `启动失败: ${(err as Error).message}`);
    }

    const run: ManagedRun = {
      pid: outcome.pid,
      pgid: outcome.pgid,
      startedAt: Date.now(),
      logFile,
      command: svc.startCommand,
      mode: outcome.mode,
      state: 'running',
      ...(outcome.unit ? { unit: outcome.unit } : {}),
      // Read fresh: onLaunchAttempt may have just re-armed a watchdog the previous record had given up on.
      // seenRunning is set now so a crash inside the first watchdog interval still counts
      respawn: {
        ...(respawnOfRun(this.runtime.get(svc.name)) ?? defaultRespawn()),
        enabled: true,
        seenRunning: true,
        note: '面板启动，已纳入崩溃看护',
      },
    };
    this.runtime.set(svc.name, run);

    const readyMs = await waitForPortReady(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', readyTimeoutMs);
    const logTail = outcome.unit ? (await this.journalTail(outcome.unit, 40)) : readLogTail(logFile, 40, 64 * 1024).content;
    const base = { name: svc.name, pid: outcome.pid, mode: outcome.mode, logFile, startedAt: run.startedAt, logTail };

    if (readyMs === null) {
      if (!isProcessAlive(outcome.pid)) {
        // A command that dies at once must not keep systemd cycling through its start limit
        if (outcome.unit) await this.units?.stop([outcome.unit]).catch(() => undefined);
        this.runtime.patch(svc.name, { state: 'failed', pid: null, exitAt: Date.now() });
        const tail = logTail.trim().split('\n').slice(-15).join('\n');
        const reason = `启动失败：进程已退出（命令: ${svc.startCommand}）`;
        this.opts.hooks?.onStartFailed(svc.name, via, reason);
        throw new ServiceError(502, `${reason}${tail ? `\n--- 日志 ---\n${tail}` : ''}`);
      }
      this.opts.hooks?.onLaunched(svc.name, via);
      this.checkCgroupAfterStart(svc.name);
      return {
        ...base,
        online: false,
        readyMs: null,
        warning: `进程已启动（PID ${outcome.pid}），但 ${readyTimeoutMs / 1000}s 内端口 ${svc.port} 未就绪；请检查启动命令或注册端口`,
      };
    }

    let daemonized = false;
    if (!isProcessAlive(outcome.pid)) {
      daemonized = true;
      this.runtime.patch(svc.name, { daemonized: true, pid: null, pgid: null });
    }
    this.opts.hooks?.onLaunched(svc.name, via);
    this.checkCgroupAfterStart(svc.name);
    return {
      ...base,
      online: true,
      readyMs,
      warning: daemonized ? '启动命令已 fork 守护化（自身退出但端口在监听）；停止请用「杀死」按端口清理' : undefined,
    };
  }

  /**
   * Starts the service as hx-app-svc-<slug>.service when systemd --user answers; null means fall back to a scope.
   * Restart=on-failure: systemd restarts a crash even while webx is down, up to 5 starts in 60s; the watchdog
   * follows the new MainPID and takes over once systemd gives up (serviceUnits.ts). A clean exit is not restarted
   * by systemd. RemainAfterExit keeps the cgroup of a command that forks into the background, as the scope did
   */
  private async startUnit(svc: RegisteredService): Promise<{ pid: number; pgid: number; mode: string; unit: string } | null> {
    const driver = this.units;
    if (!driver || !(await driver.probe()).available) return null;
    const unit = serviceUnit(svc.name);
    // A previous run that exited under RemainAfterExit still holds the name
    await driver.stop([unit]).catch(() => undefined);
    await driver.resetFailed(unit);
    await driver.startTransient({
      unit,
      description: `HX-webx 服务 ${svc.name}`,
      exec: ['/bin/bash', '-lc', shellWrapper(svc.workdir!, svc.startCommand!)],
      workdir: svc.workdir,
      env: { ...serviceEnv(svc), HX_WEBX_LAUNCHED_FROM: process.env.HOSTNAME ?? 'hx-webx' },
      restart: 'on-failure',
      restartSec: SERVICE_RESTART_SEC,
      syslogId: unit.replace(/\.service$/, ''),
      specHash: '',
      remainAfterExit: true,
    });
    const pid = (await driver.show([unit]))[0]?.mainPid ?? null;
    if (pid === null) {
      const tail = await this.journalTail(unit, 15);
      throw new Error(`${unit} 起来后没有主进程${tail ? `\n--- 日志 ---\n${tail}` : ''}`);
    }
    return { pid, pgid: pid, mode: this.host.mode, unit };
  }

  private async journalTail(unit: string, lines: number): Promise<string> {
    return this.units ? (await this.units.journal([unit], lines).catch(() => [])).join('\n') : '';
  }

  /**
   * After the ready wait systemd-run has long since moved the pid: it execs the command only once its
   * scope exists, so a port that answers already comes from inside the scope
   */
  private checkCgroupAfterStart(name: string): void {
    const placement = this.refreshCgroup(name);
    if (placement?.status === 'trapped') this.opts.hooks?.onCgroupTrapped?.(name, placement.path, trapReason(this.host));
  }

  /** Re-reads where the run's pid sits and stores it; undefined when there is no live pid to read */
  refreshCgroup(name: string): CgroupPlacement | undefined {
    const run = this.runtime.get(name);
    if (!run || run.state !== 'running' || run.pid === null || !isProcessAlive(run.pid)) return undefined;
    const cgroup = probeCgroup(run.pid);
    this.runtime.patch(name, { cgroup });
    return cgroup;
  }

  cgroupTrapped(): string[] {
    return this.runtime
      .list()
      .filter(([, run]) => run.state === 'running' && run.pid !== null && run.cgroup?.status === 'trapped' && isProcessAlive(run.pid))
      .map(([name]) => name);
  }

  /** Runs in workdir with the service env, output into the service log; a failure aborts the start */
  async runPreStart(svc: RegisteredService, via: LaunchVia, logFile: string): Promise<void> {
    const r = await runHostCommand(this.host, {
      workdir: svc.workdir!,
      command: svc.preStart!,
      env: serviceEnv(svc),
      logFile,
      label: 'preStart',
      timeoutMs: PRESTART_TIMEOUT_MS,
    });
    if (r.ok) return;
    const why = r.error ?? (r.timedOut ? `超时 ${PRESTART_TIMEOUT_MS / 1000}s` : `退出码 ${r.code}`);
    const reason = `preStart 失败（${why}），未启动服务`;
    this.opts.hooks?.onStartFailed(svc.name, via, reason);
    const tail = r.tail.trim().split('\n').slice(-15).join('\n');
    throw new ServiceError(502, `${reason}${tail ? `\n--- 日志 ---\n${tail}` : ''}`);
  }

  /** Stops the managed process group; stopped is written only once the group is really gone */
  async stop(svc: RegisteredService, signal: 'SIGTERM' | 'SIGKILL'): Promise<StopResult> {
    if (!this.opts.killEnabled) throw new ServiceError(403, '服务端已禁用停止功能（KILL_ENABLED=false）');
    const run = this.runtime.get(svc.name);
    if (!run) {
      throw new ServiceError(409, `${svc.name} 不是面板启动的（无托管记录），面板不会去杀别人起的进程；如需按端口清理请用「杀死」`);
    }
    const target = run.pgid ?? run.pid;
    if (target === null && !run.unit) throw new ServiceError(409, `${svc.name} 的命令已自行守护化，没有可终止的 PID`);

    const result = run.unit
      ? await this.stopUnit(run.unit, target, signal)
      : await terminateGroup(target!, {
          graceMs: signal === 'SIGKILL' ? 0 : (svc.stopTimeoutMs ?? DEFAULT_STOP_GRACE_MS),
          force: signal === 'SIGKILL',
        });
    if (result.ok) {
      this.runtime.patch(svc.name, { state: 'stopped', stopRequested: true, exitAt: Date.now(), daemonized: false });
    } else {
      this.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
    }
    this.opts.hooks?.onStopped(svc.name, signal, result.message);
    return { name: svc.name, signal, ok: result.ok, message: result.message, killedPids: target === null ? [] : [target] };
  }

  /** systemctl stop takes the whole cgroup, forked children included; SIGKILL goes to the group first */
  private async stopUnit(unit: string, pid: number | null, signal: 'SIGTERM' | 'SIGKILL'): Promise<{ ok: boolean; message: string }> {
    if (signal === 'SIGKILL' && pid !== null) await terminateGroup(pid, { force: true });
    if (!this.units) return pid !== null ? terminateGroup(pid, { force: signal === 'SIGKILL' }) : { ok: false, message: `systemd --user 不可用, 停不了 ${unit}` };
    try {
      await this.units.stop([unit]);
      await this.units.resetFailed(unit);
    } catch (err) {
      return { ok: false, message: `停止 ${unit} 失败: ${(err as Error).message}` };
    }
    if (pid !== null && isProcessAlive(pid)) return { ok: false, message: `${unit} 已停止, 但进程 ${pid} 仍存活` };
    return { ok: true, message: `已停止 ${unit}` };
  }

  /**
   * Units of every run with a live process, for the redeploy gate: the run's own unit, or the hxwebx-*.scope a
   * run from before the launcher sits in (read from its cgroup)
   */
  claims(): { name: string; unit: string | null; pid: number | null }[] {
    const out: { name: string; unit: string | null; pid: number | null }[] = [];
    for (const [name, run] of this.runtime.list()) {
      if (run.state !== 'running') continue;
      const alive = run.pid !== null && isProcessAlive(run.pid);
      // A unit run is claimed by name: systemd may be restarting it under a new pid right now
      if (!alive && !run.unit) continue;
      let unit = run.unit ?? null;
      if (!unit && run.pid !== null) {
        const placement = probeCgroup(run.pid);
        const last = placement.status === 'unknown' ? '' : (placement.path.split('/').pop() ?? '');
        unit = /\.(scope|service)$/.test(last) ? last : null;
      }
      out.push({ name, unit, pid: run.pid });
    }
    return out;
  }

  /**
   * Signals whatever listens on the port, then releases the managed record so the next start is not
   * blocked by a stale running claim. Survivors leave the record untouched
   */
  async killByPort(svc: RegisteredService, signal: 'SIGTERM' | 'SIGKILL'): Promise<KillByPortResult> {
    if (!this.opts.killEnabled) throw new ServiceError(403, '服务端已禁用 kill 功能（KILL_ENABLED=false）');
    const procs = await findProcessOnPort(svc.port);
    const results: KillResult[] = procs.map((p) => {
      try {
        killProcess(p.pid, signal);
        return { name: svc.name, pid: p.pid, command: p.command, signal, ok: true, message: `已发送 ${signal} 至进程 ${p.pid}` };
      } catch (err) {
        return { name: svc.name, pid: p.pid, command: p.command, signal, ok: false, message: (err as Error).message };
      }
    });

    if (procs.length === 0) {
      // Nothing to kill is not a request to keep it stopped, so stopRequested stays as it was
      const run = this.runtime.get(svc.name);
      if (run) this.runtime.patch(svc.name, { state: 'stopped', pid: null, pgid: null, daemonized: false, exitAt: Date.now() });
      return { ok: false, name: svc.name, signal, results, released: Boolean(run), message: `未找到占用端口 ${svc.port} 的进程（服务可能已停止）` };
    }

    const signalled = results.filter((r) => r.ok).map((r) => r.pid);
    const survivors = await waitForExit(signalled, signal === 'SIGKILL' ? 150 : (svc.stopTimeoutMs ?? DEFAULT_KILL_CHECK_MS));
    if (survivors.length > 0) {
      return {
        ok: false,
        name: svc.name,
        signal,
        results,
        released: false,
        message: `已发送 ${signal}，但进程 ${survivors.join(', ')} 仍存活（权限不足或进程僵死），端口 ${svc.port} 可能仍被占用`,
      };
    }

    // A SIGKILL is a failure to systemd, which would restart the unit right after this kill
    const unit = this.runtime.get(svc.name)?.unit;
    if (unit) await this.units?.stop([unit]).catch(() => undefined);
    const released = this.releaseRun(svc.name);
    this.opts.hooks?.onKilled(svc.name, signal, results.map((r) => r.pid), false);
    return { ok: true, name: svc.name, signal, results, released };
  }

  /** stopRequested keeps the watchdog from bringing back what the user just killed */
  private releaseRun(name: string): boolean {
    if (!this.runtime.get(name)) return false;
    this.runtime.patch(name, { state: 'stopped', pid: null, pgid: null, daemonized: false, exitAt: Date.now(), stopRequested: true });
    return true;
  }

  /** A record whose process still runs is kept, so the user can still stop it after re-registering */
  onUnregistered(name: string): { orphanRunning: boolean } {
    const run = this.runtime.get(name);
    if (!run) return { orphanRunning: false };
    const alive = this.isAlive(run);
    if (!alive) this.runtime.remove(name);
    return { orphanRunning: alive };
  }

  pruneOrphans(knownNames: Set<string>): string[] {
    const removed: string[] = [];
    for (const [name, run] of this.runtime.list()) {
      if (knownNames.has(name) || this.isAlive(run)) continue;
      this.runtime.remove(name);
      removed.push(name);
    }
    return removed;
  }

  async logs(name: string, tail: number): Promise<LogResult> {
    const run = this.runtime.get(name);
    const lines = Math.min(Math.max(tail, 1), 2000);
    if (run?.unit && this.units) {
      const content = await this.journalTail(run.unit, lines);
      return { name, logFile: `journal:${run.unit}`, exists: true, size: content.length, truncated: false, content };
    }
    const logFile = run?.logFile ?? this.logFileFor(name);
    const r = readLogTail(logFile, lines, 512 * 1024);
    return { name, logFile, exists: r.exists, size: r.size, truncated: r.truncated, content: r.content };
  }
}
