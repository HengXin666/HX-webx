// /api/apps: launcher HTTP surface; lifecycle lives in apps/control.ts
import { Router, type Request, type Response } from 'express';
import { LauncherError, type AppControl } from '../apps/control.js';
import type { AppRegistry } from '../apps/registry.js';
import { parseAppSpec } from '../apps/spec.js';
import { parseAppId, type AppId } from '../apps/types.js';

export interface AppRouterDeps {
  registry: AppRegistry;
  control: AppControl;
}

function send(res: Response, run: () => Promise<unknown> | unknown): void {
  Promise.resolve()
    .then(run)
    .then((data) => res.json({ ok: true, data }))
    .catch((err: Error) => {
      const status = err instanceof LauncherError ? err.status : 500;
      res.status(status).json({ ok: false, error: err.message });
    });
}

function idOf(req: Request): AppId {
  const id = parseAppId(req.params.id);
  if (!id) throw new LauncherError(400, `APP id 不合法: ${req.params.id}`);
  return id;
}

export function createAppRouter({ registry, control }: AppRouterDeps): Router {
  const router = Router();

  router.get('/apps', (_req, res) => send(res, () => control.snapshot()));

  router.get('/apps/:id', (req, res) =>
    send(res, async () => {
      const id = idOf(req);
      const snap = await control.snapshot();
      const view = snap.apps.find((a) => a.id === id);
      if (!view) throw new LauncherError(404, `没有这个 APP: ${id}`);
      return { ...view, spec: registry.get(id) };
    }),
  );

  router.post('/apps', (req, res) =>
    send(res, () => {
      const prev = registry.get(parseAppId(req.body?.id) ?? ('' as AppId));
      if (prev) throw new LauncherError(409, `APP ${prev.id} 已存在, 用 PUT 修改`);
      const parsed = parseAppSpec(req.body, Date.now());
      if (!parsed.ok) throw new LauncherError(400, parsed.error);
      return registry.upsert(parsed.value);
    }),
  );

  router.put('/apps/:id', (req, res) =>
    send(res, () => {
      const id = idOf(req);
      const prev = registry.get(id);
      if (!prev) throw new LauncherError(404, `没有这个 APP: ${id}`);
      const parsed = parseAppSpec({ ...req.body, id }, Date.now(), prev);
      if (!parsed.ok) throw new LauncherError(400, parsed.error);
      return registry.upsert(parsed.value);
    }),
  );

  /** Refuses while the app runs: removing the declaration must never orphan a live unit silently */
  router.delete('/apps/:id', (req, res) =>
    send(res, async () => {
      const id = idOf(req);
      const spec = registry.get(id);
      if (!spec) throw new LauncherError(404, `没有这个 APP: ${id}`);
      const view = (await control.snapshot()).apps.find((a) => a.id === id);
      if (view && view.units.length > 0) throw new LauncherError(409, `${spec.title} 还在运行, 先停止再删除`);
      registry.remove(id);
      return { id };
    }),
  );

  router.post('/apps/:id/start', (req, res) => send(res, () => control.start(idOf(req))));
  router.post('/apps/:id/stop', (req, res) => send(res, () => control.stop(idOf(req))));
  router.post('/apps/:id/restart', (req, res) => send(res, () => control.restart(idOf(req))));
  router.get('/apps/:id/logs', (req, res) => send(res, () => control.logs(idOf(req), Number(req.query.lines ?? 200) || 200)));

  return router;
}
