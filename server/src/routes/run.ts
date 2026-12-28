// POST /api/run: one call for an agent to register and start a service on a panel-chosen port; see .agents/notes/implemented/feature/2026-12-10-webx-run.md
import { homedir } from 'node:os';
import { isAbsolute, resolve as resolvePath } from 'node:path';
import { Router, type Request, type Response } from 'express';
import type { HealthMonitor } from '../health.js';
import { DEFAULT_PORTS, allocatePort } from '../portAlloc.js';
import { serviceDirectUrl } from '../processUtils.js';
import { projectOf } from '../project.js';
import { Registry } from '../registry.js';
import { ServiceError, type ServiceControl } from '../serviceControl.js';
import { buildServiceEntry } from '../serviceEntry.js';
import { fail, failFromError, ok } from './http.js';

export interface RunRequest {
  name: string;
  cmd: string;
  cwd: string;
  /** Only for wiring a service that must keep a known port; new services should leave it out */
  port?: number;
  pinned?: boolean;
  project?: string;
}

export interface RunResult {
  name: string;
  port: number;
  url: string;
  proxy: string;
  logs: string;
  project: string;
  online: boolean;
  readyMs: number | null;
  /** Same command, cwd and port, and it was already running: nothing was restarted */
  reused: boolean;
  warnings: string[];
  logTail?: string;
}

export function createRunRouter(deps: { registry: Registry; control: ServiceControl; health: HealthMonitor }): Router {
  const { registry, control, health } = deps;
  const router = Router();
  /** Allocation and registration are serialized so two new names never get the same port */
  let lock: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = lock.then(fn, fn);
    lock = next.catch(() => undefined);
    return next;
  };

  router.post('/run', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Partial<RunRequest>;
    const name = Registry.normalizeName(String(body.name ?? ''));
    const cmd = typeof body.cmd === 'string' ? body.cmd.trim() : '';
    const cwdRaw = typeof body.cwd === 'string' ? body.cwd.trim().replace(/^~(?=\/|$)/, homedir()) : '';
    if (!name || !Registry.isValidName(name)) return fail(res, 400, 'name 不合法：仅支持字母/数字/中划线/点，长度 1-64');
    if (!cmd) return fail(res, 400, 'cmd 必填：启动命令, 用 $PORT 或 {port} 取面板分配的端口');
    if (!cwdRaw || !isAbsolute(cwdRaw)) return fail(res, 400, 'cwd 必须是绝对路径 (webx CLI 会传当前目录)');
    const cwd = resolvePath(cwdRaw);
    const explicit = body.port === undefined || body.port === null ? undefined : Number(body.port);
    if (explicit !== undefined && (!Number.isInteger(explicit) || explicit < 1 || explicit > 65535)) return fail(res, 400, 'port 必须是 1-65535 的整数');

    const warnings: string[] = [];
    let changed = true;
    let svc;
    try {
      svc = await serial(async () => {
        const prev = registry.get(name);
        const port = explicit ?? prev?.port ?? (await allocatePort(registry));
        const other = registry.servicesOnPort(port).find((s) => s.name !== name);
        if (other) throw new ServiceError(409, `端口 ${port} 已登记给 ${other.name}; 去掉 port 让面板分配一个`);
        if (explicit !== undefined && DEFAULT_PORTS.has(explicit)) {
          warnings.push(`端口 ${explicit} 是常见默认端口, 并行开发时容易撞车; 不传 port 面板会分配 20000 以上的专属端口`);
        }
        changed = !prev || prev.startCommand !== cmd || prev.workdir !== cwd || prev.port !== port;
        const entry = buildServiceEntry(name, { ...(prev ?? {}), port, startCommand: cmd, workdir: cwd, pinned: body.pinned, project: body.project }, prev);
        return registry.register(entry);
      });
    } catch (err) {
      return failFromError(res, err);
    }

    const base = {
      name: svc.name,
      port: svc.port,
      url: serviceDirectUrl(svc),
      proxy: `/proxy/${encodeURIComponent(svc.name)}/`,
      logs: `/api/services/${encodeURIComponent(svc.name)}/logs`,
      project: projectOf(control.host, svc),
    };
    try {
      const view = control.buildRunView(svc, (await health.check(svc)).online, { withLog: false });
      const alive = view.managed && (view.state === 'running' || view.state === 'degraded');
      if (alive && !changed) {
        return ok(res, { ...base, online: view.state === 'running', readyMs: null, reused: true, warnings } satisfies RunResult);
      }
      if (alive) await control.stop(svc, 'SIGTERM');
      const r = await control.start(svc);
      health.check(svc).catch(() => undefined);
      if (!r.online) warnings.push(`端口 ${svc.port} 在就绪时间内没有应答; 命令是否用了 $PORT (或 {port})? 日志: ${base.logs}`);
      ok(res, { ...base, online: r.online, readyMs: r.readyMs, reused: false, warnings, ...(r.online ? {} : { logTail: r.logTail }) } satisfies RunResult);
    } catch (err) {
      failFromError(res, err);
    }
  });

  return router;
}
