/**
 * Planned release of one service: prepare, canary on a spare port, stop, preStart, start, settle, persist
 * prepare and canary run while the live process serves; preStart runs in the swap window, because a migration
 * of a data dir the live process locks can only run once it has exited
 * A failure after the swap began rolls back: rollbackCommand, then the previous command is started again
 * The whole release holds the service's operation lock, so the watchdog never counts its exits
 * See .agents/notes/implemented/feature/2026-12-19-graceful-release.md
 */
import { appendFileSync } from 'node:fs';
import net from 'node:net';
import type { EventStore } from './events.js';
import { runHostCommand } from './hostExec.js';
import { readLogTail, scopeUnit, spawnService, terminateGroup } from './launcher.js';
import { checkHealth, isProcessAlive } from './processUtils.js';
import { declaredPorts, foreignHolders, holdersOf, ownedBy, waitPortsFree } from './portGuard.js';
import { DEFAULT_STOP_GRACE_MS, serviceEnv } from './deployFields.js';
import { PRESTART_TIMEOUT_MS, PortConflictError, ServiceControl, ServiceError } from './serviceControl.js';
import { describeHolders } from './serviceError.js';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import type { CanarySpec, NotifyAlert, RegisteredService, ReleaseRequest, ReleaseResult, ReleaseStep, ReleaseStepName } from './types.js';

export const DEFAULT_CANARY_TIMEOUT_MS = 30_000;
export const DEFAULT_SETTLE_MS = 3_000;
/** Ports normally close with the process; this covers a slow child shutting down */
const PORT_RELEASE_MS = 5_000;
const CANARY_STOP_GRACE_MS = 5_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface ReleaseDeps {
  control: ServiceControl;
  registry: Registry;
  runtime: RuntimeStore;
  events: EventStore;
  notify?: (alert: NotifyAlert) => Promise<unknown>;
}

export function overlayEnv(base: Record<string, string> | undefined, overlay: ReleaseRequest['env']): Record<string, string> | undefined {
  const out: Record<string, string> = { ...(base ?? {}) };
  for (const [k, v] of Object.entries(overlay ?? {})) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

async function answers(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500), redirect: 'follow' });
    return res.status >= 200 && res.status < 400;
  } catch {
    return false;
  }
}

interface Progress {
  steps: ReleaseStep[];
  preStartRan: boolean;
  liveStopped: boolean;
  canaryPort: number | null;
}

export class Releaser {
  constructor(private deps: ReleaseDeps) {}

  async release(svc: RegisteredService, req: ReleaseRequest): Promise<ReleaseResult> {
    if (!svc.workdir?.trim() || !svc.startCommand?.trim()) {
      throw new ServiceError(400, `服务 ${svc.name} 未配置 workdir 与 startCommand, 无法发布`);
    }
    return this.deps.control.ops.run(svc.name, 'release', async () => {
      const run = this.deps.runtime.get(svc.name);
      if (run?.daemonized && run.state === 'running') {
        throw new ServiceError(409, `${svc.name} 的命令已自行守护化, 没有可替换的进程; 发布需要面板托管的 PID`);
      }
      // Refuse before touching anything: a foreign holder would make the swap fail after the live process is gone
      const foreign = await foreignHolders(declaredPorts(svc), this.deps.control.ownerOf(svc.name));
      if (foreign.length > 0) throw new PortConflictError(svc.name, foreign);
      return this.run(svc, req);
    });
  }

  private log(svc: RegisteredService, line: string): void {
    try {
      appendFileSync(this.deps.control.logFileFor(svc.name), `[hx-webx] ${new Date().toISOString()} release ${line}\n`, 'utf-8');
    } catch {
      /* the event log still has it */
    }
  }

  private record(svc: RegisteredService, p: Progress, step: ReleaseStepName, ok: boolean, t0: number, message: string): boolean {
    const s: ReleaseStep = { step, ok, durationMs: Date.now() - t0, message };
    p.steps.push(s);
    this.log(svc, `${step} ${ok ? 'ok' : 'failed'}: ${message}`);
    this.deps.events.append({
      level: ok ? 'info' : 'error',
      type: 'release.step',
      service: svc.name,
      message: `${svc.name} 发布步骤 ${step}: ${message}`,
      detail: { step, ok, durationMs: s.durationMs },
    });
    return ok;
  }

  private async run(svc: RegisteredService, req: ReleaseRequest): Promise<ReleaseResult> {
    const { control, runtime, events } = this.deps;
    const next: RegisteredService = { ...svc, startCommand: req.command ?? svc.startCommand, env: overlayEnv(svc.env, req.env) };
    const p: Progress = { steps: [], preStartRan: false, liveStopped: false, canaryPort: null };
    const live = runtime.get(svc.name);
    const wasRunning = Boolean(live && live.state === 'running' && live.pid !== null && isProcessAlive(live.pid));
    events.append({
      level: 'info',
      type: 'release.started',
      service: svc.name,
      message: `${svc.name} 开始发布${req.canary ? ' (含金丝雀)' : ''}${wasRunning ? '' : ' (当前未运行)'}`,
      detail: { command: next.startCommand ?? '', envKeys: Object.keys(req.env ?? {}).join(','), canary: Boolean(req.canary) },
    });
    this.log(svc, `started: command=${next.startCommand} env+=${Object.keys(req.env ?? {}).join(',') || '-'}`);

    let ok = true;
    if (req.prepare) ok = await this.hostStep(svc, p, 'prepare', req.prepare, serviceEnv(next), PRESTART_TIMEOUT_MS);
    if (ok && req.canary) ok = await this.canary(next, req.canary, p);
    if (ok && wasRunning) ok = await this.stopLive(svc, req, p);
    if (ok && req.preStart) {
      p.preStartRan = true;
      ok = await this.hostStep(svc, p, 'preStart', req.preStart, serviceEnv(next), PRESTART_TIMEOUT_MS);
    }
    if (ok) ok = await this.startNew(next, req, p);
    if (ok) ok = await this.settle(next, req, p);
    if (ok) this.persist(svc, next, p);
    if (!ok) return this.rollback(svc, req, p, wasRunning);
    return this.finish(svc, p, true, false);
  }

  private async hostStep(
    svc: RegisteredService,
    p: Progress,
    step: 'prepare' | 'preStart' | 'rollback',
    command: string,
    env: Record<string, string>,
    timeoutMs: number,
  ): Promise<boolean> {
    const t0 = Date.now();
    const r = await runHostCommand(this.deps.control.host, {
      workdir: svc.workdir!,
      command,
      env,
      logFile: this.deps.control.logFileFor(svc.name),
      label: `release:${step}`,
      timeoutMs,
    });
    const why = r.error ?? (r.timedOut ? `超时 ${Math.round(timeoutMs / 1000)}s` : `退出码 ${r.code}`);
    const tail = r.ok ? '' : ` | ${r.tail.trim().split('\n').slice(-3).join(' / ')}`;
    return this.record(svc, p, step, r.ok, t0, r.ok ? '完成' : `失败 (${why})${tail}`);
  }

  /** Starts the new command beside the live one on a spare port, waits for health, always stops it */
  private async canary(next: RegisteredService, spec: CanarySpec, p: Progress): Promise<boolean> {
    const t0 = Date.now();
    const port = spec.port ?? (await freePort());
    p.canaryPort = port;
    const url = (spec.healthUrl ?? `${next.protocol}://127.0.0.1:{port}${next.healthPath ?? '/'}`).replaceAll('{port}', String(port));
    const logFile = this.deps.control.logFileFor(`${next.name}.canary`);
    const fill = (v: string) => v.replaceAll('{port}', String(port));
    const extra = Object.fromEntries(Object.entries(spec.env ?? {}).map(([k, v]) => [k, fill(v)]));
    const env = { ...serviceEnv(next), ...extra, PORT: String(port), HX_WEBX_CANARY: '1' };
    let pgid: number | null = null;
    let message = '';
    let healthy = false;
    try {
      const out = spawnService(this.deps.control.host, {
        workdir: next.workdir!,
        command: fill(spec.command ?? next.startCommand!),
        logFile,
        env,
        unit: scopeUnit(`${next.name}-canary`),
      });
      pgid = out.pgid ?? out.pid;
      const deadline = Date.now() + (spec.timeoutMs ?? DEFAULT_CANARY_TIMEOUT_MS);
      while (Date.now() < deadline) {
        if (await answers(url)) {
          healthy = true;
          break;
        }
        if (!isProcessAlive(out.pid)) break;
        await sleep(300);
      }
      message = healthy ? `端口 ${port} 健康 (${url})` : `未通过健康检查 ${url} (${isProcessAlive(out.pid) ? '超时' : '进程已退出'})`;
    } catch (err) {
      message = `启动失败: ${(err as Error).message}`;
    }
    if (pgid !== null) {
      const stop = await terminateGroup(pgid, { graceMs: CANARY_STOP_GRACE_MS });
      if (!stop.ok) {
        healthy = false;
        message += `; 停止金丝雀失败: ${stop.message}`;
      }
    }
    if (!healthy) {
      const tail = readLogTail(logFile, 15, 16 * 1024).content.trim();
      if (tail) this.log(next, `canary log tail:\n${tail}`);
    }
    return this.record(next, p, 'canary', healthy, t0, message);
  }

  /** SIGTERM the live group, then reap listeners it owned that escaped the group, then require the ports free */
  private async stopLive(svc: RegisteredService, req: ReleaseRequest, p: Progress): Promise<boolean> {
    const t0 = Date.now();
    const { control, runtime } = this.deps;
    const run = runtime.get(svc.name)!;
    const owner = control.ownerOf(svc.name);
    const ports = declaredPorts(svc);
    const owned = (await holdersOf(ports)).filter((h) => ownedBy(h.pid, owner)).map((h) => h.pid);
    const grace = req.stopTimeoutMs ?? svc.stopTimeoutMs ?? DEFAULT_STOP_GRACE_MS;
    const r = await terminateGroup(run.pgid ?? run.pid!, { graceMs: grace });
    p.liveStopped = true;
    runtime.patch(svc.name, { state: 'stopped', pid: null, pgid: null, exitAt: Date.now() });
    for (const pid of owned.filter(isProcessAlive)) await terminateGroup(pid, { graceMs: grace });
    const left = await waitPortsFree(ports, PORT_RELEASE_MS);
    if (!r.ok || left.length > 0) {
      return this.record(svc, p, 'stop', false, t0, left.length > 0 ? `旧进程停止后端口仍被占用: ${describeHolders(left)}` : r.message);
    }
    return this.record(svc, p, 'stop', true, t0, r.message);
  }

  private async startNew(next: RegisteredService, req: ReleaseRequest, p: Progress): Promise<boolean> {
    const t0 = Date.now();
    const svc = req.readyTimeoutMs ? { ...next, readyTimeoutMs: req.readyTimeoutMs } : next;
    try {
      const r = await this.deps.control.start(svc, { via: 'release', skipPreStart: true, underOperation: true });
      if (!r.online) return this.record(next, p, 'start', false, t0, r.warning ?? '端口未就绪');
      return this.record(next, p, 'start', true, t0, `已就绪 (PID ${r.pid}, ${r.readyMs ?? '?'}ms)`);
    } catch (err) {
      return this.record(next, p, 'start', false, t0, (err as Error).message.split('\n')[0] ?? '启动失败');
    }
  }

  /** A process that binds and then dies, such as on a second port, fails here instead of after the release */
  private async settle(next: RegisteredService, req: ReleaseRequest, p: Progress): Promise<boolean> {
    const t0 = Date.now();
    const ms = req.settleMs ?? DEFAULT_SETTLE_MS;
    await sleep(ms);
    const run = this.deps.runtime.get(next.name);
    const alive = Boolean(run?.daemonized || (run?.pid != null && isProcessAlive(run.pid)));
    const healthy = alive && (await checkHealth(next.host, next.port, next.protocol, next.healthPath ?? '/', 2000));
    return this.record(next, p, 'settle', healthy, t0, healthy ? `稳定运行 ${ms}ms` : alive ? '健康检查失败' : '进程已退出');
  }

  private persist(svc: RegisteredService, next: RegisteredService, p: Progress): void {
    const t0 = Date.now();
    const changed = next.startCommand !== svc.startCommand || JSON.stringify(next.env ?? {}) !== JSON.stringify(svc.env ?? {});
    if (changed) {
      const current = this.deps.registry.get(svc.name) ?? svc;
      this.deps.registry.register({ ...current, startCommand: next.startCommand, env: next.env });
    }
    this.record(svc, p, 'persist', true, t0, changed ? '新命令与环境已写入注册表' : '注册项无变化');
  }

  private async rollback(svc: RegisteredService, req: ReleaseRequest, p: Progress, wasRunning: boolean): Promise<ReleaseResult> {
    const { control, runtime } = this.deps;
    const failed = p.steps.find((s) => !s.ok)?.step ?? 'start';
    // The new run is stopped, not failed, so the watchdog does not count it once the lock is gone
    if (p.steps.some((s) => s.step === 'start')) {
      const run = runtime.get(svc.name);
      const target = run?.state === 'running' ? (run.pgid ?? run.pid) : null;
      if (target !== null && target !== undefined) await terminateGroup(target, { graceMs: svc.stopTimeoutMs ?? DEFAULT_STOP_GRACE_MS });
      runtime.patch(svc.name, { state: 'stopped', pid: null, pgid: null, exitAt: Date.now() });
    }
    const rollbackCommand = req.rollbackCommand ?? svc.rollbackCommand;
    if (rollbackCommand && (p.preStartRan || p.liveStopped)) {
      const env = { ...serviceEnv(svc), HX_WEBX_RELEASE_FAILED_STEP: failed };
      await this.hostStep(svc, p, 'rollback', rollbackCommand, env, PRESTART_TIMEOUT_MS);
    }
    if (p.liveStopped) {
      const t0 = Date.now();
      try {
        const r = await control.start(svc, { via: 'release', skipPreStart: true, underOperation: true });
        this.record(svc, p, 'restore', r.online, t0, r.online ? `旧版本已恢复 (PID ${r.pid})` : (r.warning ?? '旧版本已启动但未就绪'));
        return this.finish(svc, p, false, r.online);
      } catch (err) {
        this.record(svc, p, 'restore', false, t0, (err as Error).message.split('\n')[0] ?? '恢复失败');
        return this.finish(svc, p, false, false);
      }
    }
    return this.finish(svc, p, false, wasRunning);
  }

  private async finish(svc: RegisteredService, p: Progress, ok: boolean, previousRunning: boolean): Promise<ReleaseResult> {
    const failed = p.steps.find((s) => !s.ok) ?? null;
    const total = p.steps.reduce((n, s) => n + s.durationMs, 0);
    const message = ok
      ? `${svc.name} 发布完成, 用时 ${Math.round(total / 1000)}s`
      : `${svc.name} 发布失败于 ${failed?.step}: ${failed?.message}; ${previousRunning ? '旧版本在运行' : '旧版本未在运行'}`;
    this.log(svc, `finished: ${message}`);
    this.deps.events.append({
      level: ok ? 'info' : 'error',
      type: 'release.finished',
      service: svc.name,
      message,
      detail: { ok, failedStep: failed?.step ?? null, previousRunning, durationMs: total },
    });
    if (!ok) {
      await this.deps.notify?.({
        kind: 'release.failed',
        level: 'error',
        service: svc.name,
        title: `发布失败${previousRunning ? '已回滚' : ''}：${svc.name}`,
        body: message,
        tag: `hx-webx:release:${svc.name}`,
      });
    }
    const run = this.deps.runtime.get(svc.name);
    return {
      name: svc.name,
      ok,
      failedStep: failed?.step ?? null,
      previousRunning: ok ? false : previousRunning,
      steps: p.steps,
      pid: run?.state === 'running' ? run.pid : null,
      canaryPort: p.canaryPort,
    };
  }
}
