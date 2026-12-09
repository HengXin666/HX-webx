// One-click redeploy: optional git pull, preStart, then restart; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { EventStore } from './events.js';
import { runHostCommand } from './hostExec.js';
import { PRESTART_TIMEOUT_MS, ServiceControl, ServiceError } from './serviceControl.js';
import { serviceEnv } from './deployFields.js';
import type { NotifyAlert, RedeployResult, RedeployStep, RegisteredService } from './types.js';

const PULL_TIMEOUT_MS = 2 * 60_000;
const COMMIT_RE = /^[0-9a-f]{7,40}$/;

export interface RedeployDeps {
  control: ServiceControl;
  events: EventStore;
  notify?: (alert: NotifyAlert) => Promise<unknown>;
}

export class Redeployer {
  private inflight = new Set<string>();

  constructor(private deps: RedeployDeps) {}

  /**
   * Build before stopping: pull and preStart run while the old instance still serves,
   * so a failed build leaves the running service untouched.
   */
  async redeploy(svc: RegisteredService, opts: { pull: boolean }): Promise<RedeployResult> {
    if (!svc.workdir?.trim() || !svc.startCommand?.trim()) {
      throw new ServiceError(400, `服务 ${svc.name} 未配置 workdir 与 startCommand, 无法重新部署`);
    }
    if (this.inflight.has(svc.name)) throw new ServiceError(409, `服务 ${svc.name} 正在重新部署`);
    this.inflight.add(svc.name);
    try {
      return await this.run(svc, opts);
    } finally {
      this.inflight.delete(svc.name);
    }
  }

  private async run(svc: RegisteredService, opts: { pull: boolean }): Promise<RedeployResult> {
    const { control, events } = this.deps;
    const startedAt = Date.now();
    const steps: RedeployStep[] = [];
    let commit: string | null = null;
    let online = false;
    const logFile = control.logFileFor(svc.name);
    events.append({
      level: 'info',
      type: 'deploy.started',
      service: svc.name,
      message: `${svc.name} 开始重新部署${opts.pull ? '（含 git pull）' : ''}`,
      detail: { pull: opts.pull },
    });
    const record = (step: RedeployStep): boolean => {
      steps.push(step);
      events.append({
        level: step.ok ? 'info' : 'error',
        type: 'deploy.step',
        service: svc.name,
        message: `${svc.name} 部署步骤 ${step.step}: ${step.message}`,
        detail: { step: step.step, ok: step.ok, durationMs: step.durationMs },
      });
      return step.ok;
    };
    const host = async (label: 'pull' | 'preStart', command: string, timeoutMs: number): Promise<boolean> => {
      const r = await runHostCommand(control.host, {
        workdir: svc.workdir!,
        command,
        env: serviceEnv(svc),
        logFile,
        label,
        timeoutMs,
      });
      if (label === 'pull') {
        const last = r.tail.trim().split('\n').pop()?.trim() ?? '';
        commit = COMMIT_RE.test(last) ? last : null;
      }
      const why = r.error ?? (r.timedOut ? '超时' : `退出码 ${r.code}`);
      return record({
        step: label,
        ok: r.ok,
        durationMs: r.durationMs,
        message: r.ok ? (label === 'pull' && commit ? `已更新到 ${commit}` : '完成') : `失败（${why}）`,
      });
    };

    let ok =
      (!opts.pull || (await host('pull', 'git pull --ff-only && git rev-parse --short HEAD', PULL_TIMEOUT_MS))) &&
      (!svc.preStart || (await host('preStart', svc.preStart, PRESTART_TIMEOUT_MS)));

    if (ok) ok = await this.stopStep(svc, record);
    if (ok) {
      const t0 = Date.now();
      try {
        const r = await control.start(svc, { via: 'panel', skipPreStart: true });
        online = r.online;
        ok = record({
          step: 'start',
          ok: true,
          durationMs: Date.now() - t0,
          message: r.online ? `已启动 (PID ${r.pid}, ${r.readyMs ?? '?'}ms 就绪)` : (r.warning ?? '已启动, 端口未就绪'),
        });
      } catch (err) {
        ok = record({ step: 'start', ok: false, durationMs: Date.now() - t0, message: (err as Error).message.split('\n')[0] ?? '启动失败' });
      }
    }

    const durationMs = Date.now() - startedAt;
    const failed = steps.find((s) => !s.ok);
    const message = ok
      ? `${svc.name} 重新部署完成${commit ? ` (${commit})` : ''}, 用时 ${Math.round(durationMs / 1000)}s`
      : `${svc.name} 重新部署失败于 ${failed?.step ?? '?'}: ${failed?.message ?? ''}`;
    events.append({
      level: ok ? 'info' : 'error',
      type: 'deploy.finished',
      service: svc.name,
      message,
      detail: { ok, durationMs, commit, online },
    });
    if (!ok) {
      await this.deps.notify?.({
        kind: 'deploy.failed',
        level: 'error',
        service: svc.name,
        title: `重新部署失败：${svc.name}`,
        body: message,
        tag: `hx-webx:deploy:${svc.name}`,
      });
    }
    return { name: svc.name, ok, steps, commit, online };
  }

  /** Stop only what the panel manages; a foreign process on the port surfaces as the start step's 409 */
  private async stopStep(svc: RegisteredService, record: (s: RedeployStep) => boolean): Promise<boolean> {
    const view = this.deps.control.buildRunView(svc, false);
    const t0 = Date.now();
    if (!view.managed || view.state === 'stopped' || view.state === 'failed' || view.daemonized) {
      return record({ step: 'stop', ok: true, durationMs: 0, message: '无需停止（未在面板托管下运行）' });
    }
    try {
      const r = await this.deps.control.stop(svc, 'SIGTERM');
      return record({ step: 'stop', ok: r.ok, durationMs: Date.now() - t0, message: r.message });
    } catch (err) {
      return record({ step: 'stop', ok: false, durationMs: Date.now() - t0, message: (err as Error).message });
    }
  }
}
