// POST /api/services/:name/redeploy; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { Router, type Request, type Response } from 'express';
import type { Redeployer } from '../deploy.js';
import type { HealthMonitor } from '../health.js';
import type { Registry } from '../registry.js';
import { ServiceError } from '../serviceControl.js';
import type { ApiResponse } from '../types.js';

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error } satisfies ApiResponse<never>);
}

export function createDeployRouter(deps: { redeployer: Redeployer; registry: Registry; health: HealthMonitor }): Router {
  const { redeployer, registry, health } = deps;
  const router = Router();

  router.post('/services/:name/redeploy', async (req: Request, res: Response) => {
    const svc = registry.get(String(req.params.name));
    if (!svc) return fail(res, 404, `服务不存在: ${req.params.name}`);
    const pull = req.body?.pull;
    if (pull !== undefined && typeof pull !== 'boolean') return fail(res, 400, 'pull 必须是布尔值');
    try {
      const result = await redeployer.redeploy(svc, { pull: pull === true });
      health.check(svc).catch(() => undefined);
      const failed = result.steps.find((s) => !s.ok);
      res.status(result.ok ? 200 : 502).json({
        ok: result.ok,
        data: result,
        ...(failed ? { error: `重新部署失败于 ${failed.step}: ${failed.message}` } : {}),
      });
    } catch (err) {
      if (err instanceof ServiceError) return fail(res, err.status, err.message);
      fail(res, 500, (err as Error).message);
    }
  });

  return router;
}
