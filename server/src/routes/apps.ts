// /api/apps: launcher HTTP surface; lifecycle lives in apps/control.ts
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { Router, type Request, type Response } from 'express';
import { LauncherError, type AppControl } from '../apps/control.js';
import { ICON_FILE_RE, type DiscoveredApp, type Discovery } from '../apps/discover.js';
import type { AppRegistry } from '../apps/registry.js';
import { parseAppSpec } from '../apps/spec.js';
import { parseAppId, type AppId, type AppSpec } from '../apps/types.js';
import { RedactedValueError, restoreRedacted } from '../redact.js';

export interface AppRouterDeps {
  registry: AppRegistry;
  control: AppControl;
  discovery: Discovery;
  /** Host path as seen from this process */
  hostPath: (p: string) => string;
}

const DISCOVER_TTL_MS = 10_000;
const ICON_MAX_BYTES = 2 * 1024 * 1024;
const MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.xpm': 'image/x-xpixmap',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** The registered app a discovered one already is: same menu entry, same unit, or same program */
export function registeredAs(item: DiscoveredApp, specs: AppSpec[]): AppSpec | undefined {
  return specs.find(
    (s) =>
      (item.desktopId !== null && s.desktopId === item.desktopId) ||
      (item.runner.type === 'unit' && s.runner.type === 'unit' && s.runner.unit === item.runner.unit) ||
      (item.exec[0] !== undefined && s.runner.type === 'transient' && s.runner.exec[0] === item.exec[0]),
  );
}

function send(res: Response, run: () => Promise<unknown> | unknown): void {
  Promise.resolve()
    .then(run)
    .then((data) => res.json({ ok: true, data }))
    .catch((err: Error) => {
      const status = err instanceof LauncherError ? err.status : err instanceof RedactedValueError ? 400 : 500;
      res.status(status).json({ ok: false, error: err.message });
    });
}

function idOf(req: Request): AppId {
  const id = parseAppId(req.params.id);
  if (!id) throw new LauncherError(400, `APP id 不合法: ${req.params.id}`);
  return id;
}

export function createAppRouter({ registry, control, discovery, hostPath }: AppRouterDeps): Router {
  const router = Router();
  let scanned: { at: number; items: DiscoveredApp[] } | null = null;
  const scan = (): DiscoveredApp[] => {
    if (!scanned || Date.now() - scanned.at > DISCOVER_TTL_MS) scanned = { at: Date.now(), items: discovery.scan() };
    return scanned.items;
  };
  const sendIcon = (res: Response, path: string | undefined | null): void => {
    if (!path) throw new LauncherError(404, '没有图标');
    if (/^https?:\/\//.test(path)) return res.redirect(path);
    const file = hostPath(path);
    if (!ICON_FILE_RE.test(path) || !existsSync(file) || statSync(file).size > ICON_MAX_BYTES) throw new LauncherError(404, '图标不可用');
    res.setHeader('content-type', MIME[extname(path).toLowerCase()] ?? 'application/octet-stream');
    res.setHeader('cache-control', 'private, max-age=3600');
    res.send(readFileSync(file));
  };
  const iconRoute = (res: Response, path: () => string | undefined | null): void => {
    try {
      sendIcon(res, path());
    } catch (err) {
      const status = err instanceof LauncherError ? err.status : 500;
      res.status(status).json({ ok: false, error: (err as Error).message });
    }
  };

  // Before /apps/:id: "claims" is a valid app id
  router.get('/apps/claims', (_req, res) => send(res, () => control.claims()));

  router.get('/apps/discover', (_req, res) =>
    send(res, () => {
      const specs = registry.list();
      return scan().map((d) => ({ ...d, registeredAs: registeredAs(d, specs)?.id ?? null }));
    }),
  );

  /** Registers discovered apps by key; an app already registered is skipped, an id clash gets a suffix */
  router.post('/apps/import', (req, res) =>
    send(res, () => {
      const keys: unknown = req.body?.keys;
      if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string')) throw new LauncherError(400, 'keys 必须是字符串数组');
      const pinned = req.body?.pinned !== false;
      const items = scan();
      const imported: AppSpec[] = [];
      const skipped: string[] = [];
      for (const key of keys as string[]) {
        const item = items.find((d) => d.key === key);
        if (!item || registeredAs(item, registry.list())) {
          skipped.push(key);
          continue;
        }
        let id = item.suggestedId as string;
        for (let n = 2; registry.get(id as AppId); n++) id = `${item.suggestedId}-${n}`;
        const parsed = parseAppSpec(
          { id, title: item.title, kind: item.kind, desktopId: item.desktopId ?? undefined, icon: item.icon ?? undefined, runner: item.runner, pinned },
          Date.now(),
        );
        if (!parsed.ok) {
          skipped.push(key);
          continue;
        }
        imported.push(registry.upsert(parsed.value));
      }
      return { imported, skipped };
    }),
  );

  router.get('/apps-icon', (req, res) =>
    iconRoute(res, () => {
      const path = String(req.query.path ?? '');
      return scan().some((d) => d.icon === path) ? path : null;
    }),
  );
  router.get('/apps/:id/icon', (req, res) => iconRoute(res, () => registry.get(idOf(req))?.icon));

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
      const parsed = parseAppSpec(restoreRedacted(req.body, undefined), Date.now());
      if (!parsed.ok) throw new LauncherError(400, parsed.error);
      return registry.upsert(parsed.value);
    }),
  );

  router.put('/apps/:id', (req, res) =>
    send(res, () => {
      const id = idOf(req);
      const prev = registry.get(id);
      if (!prev) throw new LauncherError(404, `没有这个 APP: ${id}`);
      const parsed = parseAppSpec(restoreRedacted({ ...req.body, id }, prev), Date.now(), prev);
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
