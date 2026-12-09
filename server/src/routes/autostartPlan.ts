// HTTP layer for the autostart plan, boot reports and host-level autostart status; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { Router, type Request, type Response } from 'express';
import type { Autostart } from '../autostart.js';
import { parsePlanItems, PlanError, reconcilePlan } from '../autostartPlan.js';
import type { GroupStore } from '../groups.js';
import type { HostAutostartProbe } from '../hostAutostart.js';
import type { Registry } from '../registry.js';
import type { ApiResponse } from '../types.js';

function ok<T>(res: Response, data: T): void {
  res.json({ ok: true, data } satisfies ApiResponse<T>);
}

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error } satisfies ApiResponse<never>);
}

export interface AutostartPlanRouterDeps {
  autostart: Autostart;
  groups: GroupStore;
  registry: Registry;
  hostProbe: HostAutostartProbe;
}

export function createAutostartPlanRouter(deps: AutostartPlanRouterDeps): Router {
  const { autostart, groups, registry, hostProbe } = deps;
  const router = Router();

  router.get('/autostart/plan', (_req: Request, res: Response) => ok(res, autostart.currentPlan()));

  /** Group items here also set that group's autostart flag, so the two never disagree */
  router.put('/autostart/plan', (req: Request, res: Response) => {
    try {
      const items = parsePlanItems(req.body?.items, { group: (n) => groups.has(n), service: (n) => registry.has(n) });
      const wanted = new Set(items.filter((i) => i.kind === 'group').map((i) => i.name));
      for (const g of groups.list()) {
        if (g.autostart !== wanted.has(g.name)) groups.upsert({ ...g, autostart: wanted.has(g.name) });
      }
      const plan = reconcilePlan({ version: 1, items }, groups.list());
      autostart.plan.save(plan);
      ok(res, plan);
    } catch (err) {
      if (err instanceof PlanError) return fail(res, 400, err.message);
      fail(res, 500, (err as Error).message);
    }
  });

  router.get('/autostart/boots', (req: Request, res: Response) => ok(res, autostart.boots.list(Number(req.query.limit ?? 20) || 20)));

  router.get('/autostart/host', async (req: Request, res: Response) => ok(res, await hostProbe.status(req.query.refresh === '1')));

  return router;
}
