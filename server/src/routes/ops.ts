/**
 * 运维 API —— `/api/ops/*`：事件流、看护总览与开关、通知通道体检。
 *
 * 分层与其余路由一致：这里只做 HTTP 语义（参数校验、状态码、视图组装），
 * 判定在 supervisor.ts、动作在 watchdog.ts、落盘在 events.ts。
 *
 * 两条边界：
 *  1. **只读 + 显式动作**：事件流与看护总览是只读的；唯一的写操作是"开关某个服务的看护"
 *     与"手动巡检一轮"。不做"一键重启所有服务"这类批量危险动作 —— 批量动作容易在
 *     用户没看清影响范围时把环境搞乱，而单个服务的启停面板上已经有了。
 *  2. **看护开关不碰注册项**：写的是 `runtime.json` 的派生状态（见 types.ts 的 RespawnState）。
 *     注册项是用户的配置资产，运行期状态不改配置 —— 与本仓既有分层一致。
 *
 * 决策见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
 */
import { Router, type Request, type Response } from 'express';
import type { EventStore, OpsEvent, OpsEventLevel } from '../events.js';
import type { Notifier } from '../notify.js';
import type { Registry } from '../registry.js';
import type { Watchdog } from '../watchdog.js';
import { WATCHDOG_INTERVAL_MS } from '../watchdog.js';
import { summarizeWatchdog } from '../supervisor.js';
import type { ApiResponse } from '../types.js';

function ok<T>(res: Response, data: T): void {
  res.json({ ok: true, data } satisfies ApiResponse<T>);
}

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error } satisfies ApiResponse<never>);
}

const LEVELS = new Set(['info', 'warn', 'error', '']);

export interface OpsRouterDeps {
  events: EventStore;
  watchdog: Watchdog;
  notifier: Notifier;
  registry: Registry;
}

export function createOpsRouter(deps: OpsRouterDeps): Router {
  const { events, watchdog, notifier, registry } = deps;
  const router = Router();

  /**
   * 事件流。
   *
   * `day` 给了就从**磁盘**读那一天（服务端重启前的历史也在），否则读内存环（最快）。
   * 这一条是"维护日志"的核心可用性：重启一次就查不到刚才发生了什么,
   * 那这份日志就只是调试输出而不是运维记录。
   */
  router.get('/ops/events', (req: Request, res: Response) => {
    const level = String(req.query.level ?? '');
    if (!LEVELS.has(level)) return fail(res, 400, 'level 必须是 info / warn / error');
    const limit = Number(req.query.limit ?? 200);
    const since = Number(req.query.since ?? 0);
    const service = req.query.service ? String(req.query.service) : undefined;
    const day = req.query.day ? String(req.query.day) : undefined;

    const query = {
      limit: Number.isFinite(limit) ? limit : 200,
      ...(level ? { level: level as OpsEventLevel } : {}),
      ...(service ? { service } : {}),
      ...(since > 0 ? { since } : {}),
    };
    let list: OpsEvent[];
    if (day) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return fail(res, 400, 'day 必须是 YYYY-MM-DD');
      const [y, m, d] = day.split('-').map(Number) as [number, number, number];
      list = events.readDay(new Date(y, m - 1, d, 12).getTime(), query.limit);
      if (query.level) list = list.filter((e) => e.level === query.level);
      if (query.service) list = list.filter((e) => e.service === query.service);
    } else {
      list = events.list(query);
    }
    ok(res, {
      events: list,
      /** 有哪些天的事件文件（新的在前），面板做日期切换 */
      days: events.days(),
      /** 当前进程内存里保留了多少条 */
      buffered: events.list({ limit: 500 }).length,
      /** 事件日志占用字节 */
      bytes: events.bytes(),
    });
  });

  /** 看护总览：每个服务一行 + 汇总数字 + 通知通道体检 */
  router.get('/ops/watchdog', (_req: Request, res: Response) => {
    const items = watchdog.overview();
    const notify = notifier.availability();
    ok(res, {
      enabled: (process.env.HX_WEBX_WATCHDOG ?? '1') !== 'false',
      intervalMs: WATCHDOG_INTERVAL_MS,
      stats: summarizeWatchdog(items),
      notify,
      items,
    });
  });

  /** 开关某个服务的崩溃看护 */
  router.post('/ops/watchdog/:name', (req: Request, res: Response) => {
    const name = String(req.params.name);
    const svc = registry.get(name);
    if (!svc) return fail(res, 404, `服务不存在: ${name}`);
    if (typeof req.body?.enabled !== 'boolean') return fail(res, 400, 'enabled 必须是布尔值');
    try {
      const item = watchdog.setEnabled(svc, req.body.enabled);
      ok(res, { item, stats: summarizeWatchdog(watchdog.overview()) });
    } catch (err) {
      // 没托管记录 = 手起的服务，看护本来就管不到它（与「停止只停面板托管的」同一条边界）
      return fail(res, 409, (err as Error).message);
    }
  });

  /** 手动巡检一轮（"现在就看一遍有没有崩的"，不等到下一个 5s tick） */
  router.post('/ops/watchdog/tick', async (_req: Request, res: Response) => {
    const acted = await watchdog.tick('manual');
    ok(res, { acted, stats: summarizeWatchdog(watchdog.overview()) });
  });

  /** 发一条测试通知（把"通道到底通不通"变成一次可点验的动作） */
  router.post('/ops/notify/test', async (_req: Request, res: Response) => {
    const result = await watchdog.testNotify();
    if (!result.ok) return fail(res, 503, result.reason ?? '通知通道不可用');
    ok(res, result);
  });

  return router;
}
