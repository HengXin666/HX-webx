// Projects, and /api/groups kept as a thin compatibility layer over them; see .agents/notes/implemented/feature/2026-12-10-webx-run.md
import { Router, type Request, type Response } from 'express';
import type { GroupControl } from '../groupControl.js';
import type { HealthMonitor } from '../health.js';
import { projectOf } from '../project.js';
import type { Registry } from '../registry.js';
import type { ServiceControl } from '../serviceControl.js';
import type { RegisteredService } from '../types.js';
import { fail, ok } from './http.js';

export function createProjectRouter(deps: { registry: Registry; health: HealthMonitor; control: ServiceControl; groupControl: GroupControl }): Router {
  const { registry, health, control, groupControl } = deps;
  const router = Router();

  const projects = (): Map<string, RegisteredService[]> => {
    const out = new Map<string, RegisteredService[]>();
    for (const s of registry.list()) {
      const p = projectOf(control.host, s);
      out.set(p, [...(out.get(p) ?? []), s]);
    }
    return out;
  };
  const view = (name: string, members: RegisteredService[]) => ({
    name,
    members: members.map((m) => m.name),
    total: members.length,
    onlineCount: members.filter((m) => health.get(m.name).online).length,
  });

  for (const base of ['/projects', '/groups']) {
    router.get(base, async (_req: Request, res: Response) => {
      await health.checkMany(registry.list());
      ok(res, [...projects()].map(([n, m]) => view(n, m)));
    });
    router.get(`${base}/:name`, (req: Request, res: Response) => {
      const members = projects().get(req.params.name as string);
      if (!members) return fail(res, 404, `项目不存在: ${req.params.name}`);
      ok(res, view(req.params.name as string, members));
    });
    router.post(`${base}/:name/start`, async (req: Request, res: Response) => {
      const members = projects().get(req.params.name as string);
      if (!members) return fail(res, 404, `项目不存在: ${req.params.name}`);
      ok(res, await groupControl.startAll(req.params.name as string, members));
    });
    router.post(`${base}/:name/stop`, async (req: Request, res: Response) => {
      const members = projects().get(req.params.name as string);
      if (!members) return fail(res, 404, `项目不存在: ${req.params.name}`);
      ok(res, await groupControl.stopAll(req.params.name as string, members));
    });
  }

  /** Old group create: puts the members into a project of that name */
  router.post('/groups', (req: Request, res: Response) => {
    const name = String(req.body?.name ?? '').trim();
    const members: unknown = req.body?.members;
    if (!name || !Array.isArray(members)) return fail(res, 400, '需要 name 和 members 数组');
    const unknown = members.map(String).filter((m) => !registry.has(m));
    if (unknown.length > 0) return fail(res, 400, `这些成员还没有注册: ${unknown.join(', ')}`);
    for (const m of members.map(String)) registry.register({ ...registry.get(m)!, project: name });
    ok(res, view(name, projects().get(name) ?? []));
  });

  /** Old group delete: clears the project override of its members; processes are untouched */
  router.delete('/groups/:name', (req: Request, res: Response) => {
    const name = req.params.name as string;
    const touched = registry.list().filter((s) => s.project === name);
    for (const s of touched) registry.register({ ...s, project: undefined });
    ok(res, { removed: touched.length > 0 });
  });

  return router;
}
