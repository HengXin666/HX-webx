// HTTP layer for notification channels, routing rules, quiet hours and the in-panel center; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { Router, type Request, type Response } from 'express';
import { NotifyConfigError } from '../notifyConfig.js';
import type { NotifyHub } from '../notifyHub.js';
import type { ApiResponse } from '../types.js';

function ok<T>(res: Response, data: T): void {
  res.json({ ok: true, data } satisfies ApiResponse<T>);
}

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error } satisfies ApiResponse<never>);
}

export function createNotifyRouter(hub: NotifyHub): Router {
  const router = Router();

  router.get('/notify/config', (_req: Request, res: Response) => ok(res, hub.view()));

  router.put('/notify/config', (req: Request, res: Response) => {
    try {
      ok(res, hub.update(req.body));
    } catch (err) {
      if (err instanceof NotifyConfigError) return fail(res, 400, err.message);
      fail(res, 500, (err as Error).message);
    }
  });

  router.post('/notify/channels/:id/test', async (req: Request, res: Response) => {
    const result = await hub.test(String(req.params.id));
    if (!result) return fail(res, 404, `通知渠道不存在: ${req.params.id}`);
    res.status(result.ok ? 200 : 502).json({ ok: result.ok, data: result, ...(result.ok ? {} : { error: result.reason ?? '发送失败' }) });
  });

  router.get('/notify/center', (req: Request, res: Response) => ok(res, hub.centerView(Number(req.query.limit ?? 50))));

  router.post('/notify/center/read', (req: Request, res: Response) => {
    const until = req.body?.until;
    if (until !== undefined && !(Number.isFinite(Number(until)) && Number(until) > 0)) return fail(res, 400, 'until 必须是 epoch 毫秒');
    ok(res, hub.markRead(until === undefined ? undefined : Number(until)));
  });

  return router;
}
