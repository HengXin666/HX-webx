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
import { detectHostContext, hostPath, readLogTail, scopeUnit, spawnService, terminateGroup, type HostContext } from './launcher.js';
import { findProcessOnPort, isProcessAlive, killProcess, waitForPortReady } from './processUtils.js';
import { declaredPorts, foreignHolders, type PortOwner } from './portGuard.js';
import { OperationLock } from './operations.js';
import { PortConflictError, ServiceError } from './serviceError.js';
import { DEFAULT_KILL_CHECK_MS, DEFAULT_READY_TIMEOUT_MS, DEFAULT_STOP_GRACE_MS, serviceEnv } from './deployFields.js';
import { runHostCommand, waitForExit } from './hostExec.js';
import { defaultRespawn, respawnOfRun } from './supervisor.js';
import { buildRunView } from './runView.js';
import type { KillByPortResult, KillResult, LaunchResult, LogResult, ManagedRun, RegisteredService, RunView, StopResult } from './types.js';

/** preStart is a build step, so it gets minutes rather than the start window */
export const PRESTART_TIMEOUT_MS = 10 * 60_000;

export { PortConflictError, ServiceError } from './serviceError.js';

/** Who started it: a watchdog restart keeps the crash count, every other start clears it */
export type LaunchVia = 'panel' | 'boot' | 'watchdog' | 'restart' | 'release';

/** Lifecycle hooks implemented by watchdog.ts; declared here so the dependency stays one way */
export interface OpsHooks {
  /** Fires before spawn: pressing start is the intent, whether or not it then succeeds */
  onLaunchAttempt(name: string, via: LaunchVia): void;
  onLaunched(name: string, via: LaunchVia): void;
  onStartFailed(name: string, via: LaunchVia, reason: string): void;
  onStopped(name: string, signal: string, message: string): void;
  onKilled(name: string, signal: string, pids: number[], unregistered: boolean): void;
}

export interface StartOptions {
  via?: LaunchVia;
  /** Redeploy already ran preStart before stopping the old instance */
  skipPreStart?: boolean;
  /** Called from inside the planned operation that holds this service's lock */
  underOperation?: boolean;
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
  /** Planned stop, restart and release; the watchdog skips a service while it holds one */
  readonly ops = new OperationLock();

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
      {
        runtime: this.runtime,
        host: this.host,
        killEnabled: this.opts.killEnabled,
        logFileFor: (n) => this.logFileFor(n),
        operation: (n) => this.ops.get(n),
      },
      svc,
      probedOnline,
      opts,
    );
  }

  /** The process tree a run owns, so its own listeners are not mistaken for a conflict */
  ownerOf(name: string): PortOwner | undefined {
    const run = this.runtime.get(name);
    if (!run || run.state !== 'running') return undefined;
    return { pid: run.pid, pgid: run.pgid, unit: run.unit };
  }

  async start(svc: RegisteredService, opts: StartOptions = {}): Promise<LaunchResult> {
    const op = this.ops.get(svc.name);
    if (op && !opts.underOperation) throw new ServiceError(409, `${svc.name} 正在进行计划操作 ${op.kind}, 请等它结束`);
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
    // Port preflight: launching into a held port only exits and feeds the crash counter
    const holders = await foreignHolders(declaredPorts(svc));
    if (holders.length > 0) throw new PortConflictError(svc.name, holders);

    this.opts.hooks?.onLaunchAttempt(svc.name, via);

    const logFile = this.logFileFor(svc.name);
    // Crash restarts skip preStart: the code did not change, and a long build would hold the watchdog tick
    if (svc.preStart && !opts.skipPreStart && via !== 'watchdog') await this.runPreStart(svc, via, logFile);
    const readyTimeoutMs = svc.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    const unit = scopeUnit(svc.name);
    let outcome;
    try {
      outcome = spawnService(this.host, {
        workdir: svc.workdir,
        command: svc.startCommand,
        logFile,
        env: serviceEnv(svc),
        unit,
      });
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
      unit,
      // Read fresh: onLaunchAttempt may have just re-armed a watchdog the previous record had given up on.
      // seenRunning is set now so a crash inside the first watchdog interval still counts
      respawn: {
        ...(respawnOfRun(this.runtime.get(svc.name)) ?? defaultRespawn()),
        enabled: true,
        seenRunning: true,
        portBlocked: undefined,
        note: '面板启动，已纳入崩溃看护',
      },
    };
    this.runtime.set(svc.name, run);

    const readyMs = await waitForPortReady(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', readyTimeoutMs);
    const logTail = readLogTail(logFile, 40, 64 * 1024).content;
    const base = { name: svc.name, pid: outcome.pid, mode: outcome.mode, logFile, startedAt: run.startedAt, logTail };

    if (readyMs === null) {
      if (!isProcessAlive(outcome.pid)) {
        this.runtime.patch(svc.name, { state: 'failed', pid: null, exitAt: Date.now() });
        const tail = logTail.trim().split('\n').slice(-15).join('\n');
        const reason = `启动失败：进程已退出（命令: ${svc.startCommand}）`;
        this.opts.hooks?.onStartFailed(svc.name, via, reason);
        throw new ServiceError(502, `${reason}${tail ? `\n--- 日志 ---\n${tail}` : ''}`);
      }
      this.opts.hooks?.onLaunched(svc.name, via);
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
    return {
      ...base,
      online: true,
      readyMs,
      warning: daemonized ? '启动命令已 fork 守护化（自身退出但端口在监听）；停止请用「杀死」按端口清理' : undefined,
    };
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
  async stop(svc: RegisteredService, signal: 'SIGTERM' | 'SIGKILL', opts: { underOperation?: boolean } = {}): Promise<StopResult> {
    if (opts.underOperation) return this.stopImpl(svc, signal);
    return this.ops.run(svc.name, 'stop', () => this.stopImpl(svc, signal));
  }

  /** Stop then start under one lock, so the planned exit in between is never seen as a crash */
  async restart(svc: RegisteredService): Promise<{ stop: StopResult | null; start: LaunchResult }> {
    return this.ops.run(svc.name, 'restart', async () => {
      const run = this.runtime.get(svc.name);
      let stop: StopResult | null = null;
      if (run && !run.daemonized && this.isAlive(run)) {
        stop = await this.stopImpl(svc, 'SIGTERM');
        if (!stop.ok) throw new ServiceError(500, `重启中止: 旧进程未能停止 (${stop.message})`);
      }
      const start = await this.start(svc, { via: 'restart', underOperation: true });
      return { stop, start };
    });
  }

  private async stopImpl(svc: RegisteredService, signal: 'SIGTERM' | 'SIGKILL'): Promise<StopResult> {
    if (!this.opts.killEnabled) throw new ServiceError(403, '服务端已禁用停止功能（KILL_ENABLED=false）');
    const run = this.runtime.get(svc.name);
    if (!run) {
      throw new ServiceError(409, `${svc.name} 不是面板启动的（无托管记录），面板不会去杀别人起的进程；如需按端口清理请用「杀死」`);
    }
    const target = run.pgid ?? run.pid;
    if (target === null) throw new ServiceError(409, `${svc.name} 的命令已自行守护化，没有可终止的 PID`);

    const result = await terminateGroup(target, {
      graceMs: signal === 'SIGKILL' ? 0 : (svc.stopTimeoutMs ?? DEFAULT_STOP_GRACE_MS),
      force: signal === 'SIGKILL',
    });
    if (result.ok) {
      this.runtime.patch(svc.name, { state: 'stopped', stopRequested: true, exitAt: Date.now(), daemonized: false });
    } else {
      this.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
    }
    this.opts.hooks?.onStopped(svc.name, signal, result.message);
    return { name: svc.name, signal, ok: result.ok, message: result.message, killedPids: [target] };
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

  logs(name: string, tail: number): LogResult {
    const run = this.runtime.get(name);
    const logFile = run?.logFile ?? this.logFileFor(name);
    const r = readLogTail(logFile, Math.min(Math.max(tail, 1), 2000), 512 * 1024);
    return { name, logFile, exists: r.exists, size: r.size, truncated: r.truncated, content: r.content };
  }
}
