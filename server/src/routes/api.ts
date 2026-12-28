// /api/services and /api/info: registration, the two lifecycle verbs (start, stop) and remove
import { Router, type Request, type Response } from 'express';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';
import { ServiceControl } from '../serviceControl.js';
import { buildServiceEntry } from '../serviceEntry.js';
import { projectOf } from '../project.js';
import { portRange } from '../portAlloc.js';
import type { RegisterRequest, RegisteredService, ServiceView, UpdateServiceRequest } from '../types.js';
import { fail, failFromError, ok } from './http.js';

export interface ApiOptions {
  killEnabled: boolean;
  dataDir: string;
  bootedAt: number;
  version: string;
}

export function createApiRouter(registry: Registry, health: HealthMonitor, control: ServiceControl, opts: ApiOptions): Router {
  const router = Router();

  const viewOf = (s: RegisteredService, online: boolean): ServiceView => ({
    ...s,
    ...health.get(s.name),
    project: projectOf(control.host, s),
    run: control.buildRunView(s, online),
  });
  const find = (req: Request, res: Response): RegisteredService | undefined => {
    const s = registry.get(req.params.name as string);
    if (!s) fail(res, 404, `服务不存在: ${req.params.name}`);
    return s;
  };

  router.get('/services', async (_req: Request, res: Response) => {
    const services = registry.list();
    await health.checkMany(services);
    ok(res, services.map((s) => viewOf(s, health.get(s.name).online)));
  });

  router.get('/services/:name', async (req: Request, res: Response) => {
    const s = find(req, res);
    if (!s) return;
    ok(res, viewOf(s, (await health.check(s)).online));
  });

  /** Register or overwrite; use POST /api/run to have the panel pick the port and start it */
  router.post('/services', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as RegisterRequest;
    const name = Registry.normalizeName(String(body.name ?? '').trim());
    try {
      const merged = registry.register(buildServiceEntry(name, body, registry.get(name)));
      health.check(merged).catch(() => undefined);
      ok(res, viewOf(merged, health.get(merged.name).online));
    } catch (err) {
      failFromError(res, err);
    }
  });

  /** Edit; the name is the key and cannot change */
  router.put('/services/:name', (req: Request, res: Response) => {
    const prev = find(req, res);
    if (!prev) return;
    try {
      const merged = registry.register(buildServiceEntry(prev.name, (req.body ?? {}) as UpdateServiceRequest, prev));
      health.check(merged).catch(() => undefined);
      ok(res, viewOf(merged, health.get(merged.name).online));
    } catch (err) {
      failFromError(res, err);
    }
  });

  /** Remove = stop the process the panel started (if any) + unregister; a service it did not start is only forgotten */
  router.delete('/services/:name', async (req: Request, res: Response) => {
    const s = find(req, res);
    if (!s) return;
    try {
      const run = control.buildRunView(s, true, { withLog: false });
      const stopped = run.managed && run.canStop && opts.killEnabled ? await control.stop(s, 'SIGTERM') : null;
      registry.unregister(s.name);
      const { orphanRunning } = control.onUnregistered(s.name);
      ok(res, { removed: true, stopped: stopped?.ok ?? false, orphanRunning });
    } catch (err) {
      failFromError(res, err);
    }
  });

  router.post('/services/:name/start', async (req: Request, res: Response) => {
    const s = find(req, res);
    if (!s) return;
    try {
      const result = await control.start(s);
      health.check(s).catch(() => undefined);
      ok(res, result);
    } catch (err) {
      failFromError(res, err);
    }
  });

  /** SIGTERM, then SIGKILL after stopTimeoutMs; a service the panel did not start is stopped by its port */
  const stop = async (req: Request, res: Response) => {
    const s = find(req, res);
    if (!s) return;
    try {
      const result = await control.stopAny(s);
      health.check(s).catch(() => undefined);
      if (!result.ok) return fail(res, 409, result.message);
      ok(res, result);
    } catch (err) {
      failFromError(res, err);
    }
  };
  router.post('/services/:name/stop', stop);
  /** Older clients: terminate and kill are the same stop now */
  router.post('/services/:name/kill', stop);

  router.post('/services/:name/pin', (req: Request, res: Response) => {
    const prev = find(req, res);
    if (!prev) return;
    if (typeof req.body?.pinned !== 'boolean') return fail(res, 400, 'pinned 必须是布尔值');
    const merged = registry.register({ ...prev, pinned: req.body.pinned });
    ok(res, viewOf(merged, health.get(merged.name).online));
  });

  router.get('/services/:name/logs', (req: Request, res: Response) => {
    const s = find(req, res);
    if (!s) return;
    const tail = Number(req.query.tail ?? 200);
    ok(res, control.logs(s.name, Number.isFinite(tail) ? tail : 200));
  });

  router.get('/info', (_req: Request, res: Response) => {
    const host = control.host;
    ok(res, {
      version: opts.version,
      name: 'HX-Webx Registry',
      serviceCount: registry.list().length,
      killEnabled: opts.killEnabled,
      launchEnabled: opts.killEnabled,
      execMode: host.mode,
      execDetail: host.detail,
      execReason: host.reason,
      hostPid: host.hostPid,
      hostUid: host.uid,
      hostGid: host.gid,
      hostHome: host.home,
      dataDir: opts.dataDir,
      uptimeSec: Math.round(process.uptime()),
      startedAt: opts.bootedAt,
      proxyPrefix: '/proxy',
      apiPrefix: '/api',
      pid: process.pid,
      bootedAt: opts.bootedAt,
      portRange: portRange(),
    });
  });

  return router;
}
