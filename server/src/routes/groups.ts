/**
 * 服务组 API —— `/api/groups`（分组展示 + 一键启停）与 `/api/autostart`（自启动状态）。
 *
 * 分层与 routes/api.ts 一致：这里只做 HTTP 语义（校验、状态码、视图组装），
 * 批量动作的业务逻辑在 groupControl.startGroup/stopGroup，自启编排在 autostart.ts。
 *
 * 两条边界（都写在决策记录里，别顺手放宽）：
 *  1. **写入时严格、读取时宽容**：POST /groups 时成员必须已注册（打错名字当场 400）；
 *     但组存下来之后成员被注销/TTL 到期，组不会报错 —— 视图里标成 missing，
 *     自启编排跳过它。理由：写的时候打错字是错误，跑的时候服务不在是常态。
 *  2. **组不落运行态**：组的"跑没跑"由成员聚合，见 groupControl.buildGroupView。
 */
import { Router, type Request, type Response } from 'express';
import { GroupStore } from '../groups.js';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';
import type { GroupControl } from '../groupControl.js';
import type { Autostart } from '../autostart.js';
import type {
  ApiResponse,
  GroupRequest,
  RegisteredService,
  ServiceGroup,
  ServiceGroupView,
} from '../types.js';

function ok<T>(res: Response, data: T): void {
  const body: ApiResponse<T> = { ok: true, data };
  res.json(body);
}

function fail(res: Response, status: number, error: string): void {
  const body: ApiResponse<never> = { ok: false, error };
  res.status(status).json(body);
}

export interface GroupRouterDeps {
  groups: GroupStore;
  registry: Registry;
  health: HealthMonitor;
  /** 组的批量启停（组逻辑在 groupControl.ts，路由层不碰进程） */
  groupControl: GroupControl;
  /** 自启动编排器；为 null 时 /autostart 如实报 unavailable（不会假装有） */
  autostart: Autostart | null;
}

export function createGroupRouter(deps: GroupRouterDeps): Router {
  const { groups, registry, health, groupControl, autostart } = deps;
  const router = Router();

  /** 已注册的成员服务对象（组里可能留着已注销的名字，这里过滤掉） */
  const memberServices = (names: string[]): RegisteredService[] =>
    names
      .map((n) => registry.get(n))
      .filter((s): s is RegisteredService => Boolean(s));

  /** 组内成员的在线状态（复用健康监控，不额外发 HTTP） */
  const probe = async (group: ServiceGroup): Promise<Map<string, boolean>> => {
    const svcs = memberServices(group.members);
    await health.checkMany(svcs);
    return new Map(svcs.map((s) => [s.name, health.get(s.name).online]));
  };

  const viewOf = (group: ServiceGroup, probed: Map<string, boolean>): ServiceGroupView =>
    groupControl.buildGroupView(group, probed);

  /** 组列表（含成员实时运行态；面板的成组视图就靠它一次拿全） */
  router.get('/groups', async (_req: Request, res: Response) => {
    const all = groups.list();
    // 一次把所有成员的服务取出来批量探活，避免每个组各发一轮
    const memberNames = new Set(all.flatMap((g) => g.members));
    const svcs = memberServices([...memberNames]);
    await health.checkMany(svcs);
    const probed = new Map(svcs.map((s) => [s.name, health.get(s.name).online]));
    ok(res, all.map((g) => viewOf(g, probed)));
  });

  router.get('/groups/:name', async (req: Request, res: Response) => {
    const g = groups.get(req.params.name as string);
    if (!g) return fail(res, 404, `服务组不存在: ${req.params.name}`);
    ok(res, viewOf(g, await probe(g)));
  });

  /** 注册 / 更新服务组（同名覆盖，与 POST /services 同一套语义） */
  router.post('/groups', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as GroupRequest;
    const name = GroupStore.normalizeName(String(body.name ?? ''));
    if (!name || !GroupStore.isValidName(name)) {
      return fail(res, 400, '组名不合法：仅支持字母/数字/中划线/点，长度 1-64');
    }
    if (!Array.isArray(body.members)) {
      return fail(res, 400, 'members 必须是服务注册名的数组（可以为空数组）');
    }
    // 写入时严格：成员必须已注册。写错名字当场拒绝，
    // 好过存下来一个永远 missing 的成员 —— 前者一眼能改，后者要等到自启才发现。
    const unknown = body.members
      .map((m) => String(m).trim().toLowerCase())
      .filter((m) => m && !registry.has(m));
    if (unknown.length > 0) {
      return fail(res, 400, `这些成员还没有注册，请先注册服务或用正确的注册名: ${unknown.join(', ')}`);
    }

    const entry: ServiceGroup = {
      name,
      title: body.title,
      description: body.description,
      order: Number.isFinite(Number(body.order)) ? Number(body.order) : 0,
      members: body.members.map((m) => String(m).trim().toLowerCase()).filter(Boolean),
      autostart: Boolean(body.autostart),
      source: body.source === 'ai' || body.source === 'cli' ? body.source : 'manual',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const merged = groups.upsert(entry);
    ok(res, viewOf(merged, new Map()));
  });

  router.delete('/groups/:name', (req: Request, res: Response) => {
    const name = req.params.name as string;
    if (!groups.delete(name)) return fail(res, 404, `服务组不存在: ${name}`);
    // 删组只删【编排】。成员的进程一个都不动 —— 这与 DELETE /services 的语义一致。
    ok(res, { removed: true, hint: '组已删除；成员的进程未受影响（要停服务请用组「停止」或单个服务的停止/杀死）' });
  });

  /** 一键启动整组（按 members 顺序串行，逐个等端口就绪） */
  router.post('/groups/:name/start', async (req: Request, res: Response) => {
    const g = groups.get(req.params.name as string);
    if (!g) return fail(res, 404, `服务组不存在: ${req.params.name}`);
    const result = await groupControl.startGroup(g, { source: 'user' });
    health.checkMany(memberServices(g.members)).catch(() => undefined);
    ok(res, result);
  });

  /** 一键停止整组（按启动顺序反序停；只停面板托管的进程组） */
  router.post('/groups/:name/stop', async (req: Request, res: Response) => {
    const g = groups.get(req.params.name as string);
    if (!g) return fail(res, 404, `服务组不存在: ${req.params.name}`);
    const result = await groupControl.stopGroup(g);
    health.checkMany(memberServices(g.members)).catch(() => undefined);
    ok(res, result);
  });

  /** 自启动状态：实现方式 + 上次编排结果（面板只读展示，不猜） */
  router.get('/autostart', (_req: Request, res: Response) => {
    if (!autostart) {
      return ok(res, {
        mode: 'none' as const,
        detail: '自启动编排未启用',
        enabled: false,
        last: null,
        groups: [],
      });
    }
    ok(res, {
      mode: autostart.mode,
      detail: autostart.detail,
      enabled: (process.env.HX_WEBX_AUTOSTART ?? '1') !== 'false',
      last: autostart.getLast(),
      // 面板要能一眼看出"哪些组会在开机时被带起来"
      groups: groups.list().map((g) => ({ name: g.name, title: g.title, autostart: g.autostart, members: g.members })),
      plan: autostart.currentPlan().items,
    });
  });

  /** 手动跑一轮自启编排（"现在就把该起的按组起一遍"） */
  router.post('/autostart/run', async (_req: Request, res: Response) => {
    if (!autostart) return fail(res, 503, '自启动编排未启用');
    const result = await autostart.run('manual');
    ok(res, result);
  });

  return router;
}
