import { Router, type Request, type Response } from 'express';
import { homedir } from 'node:os';
// 起别名: 本文件里 `path` 已被用作服务的"根路径前缀"变量, 不能占用该名字
import { resolve as resolvePath } from 'node:path';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';
import { findProcessOnPort, killProcess } from '../processUtils.js';
import type {
  ApiResponse,
  KillResult,
  PortQueryResult,
  ProcessInfo,
  RegisterRequest,
  RegisteredService,
  ServiceView,
} from '../types.js';

function ok<T>(res: Response, data: T): void {
  const body: ApiResponse<T> = { ok: true, data };
  res.json(body);
}

function fail(res: Response, status: number, error: string): void {
  const body: ApiResponse<never> = { ok: false, error };
  res.status(status).json(body);
}

export function createApiRouter(
  registry: Registry,
  health: HealthMonitor,
  opts: { killEnabled: boolean },
): Router {
  const router = Router();

  /** 服务列表（含实时在线状态） */
  router.get('/services', async (_req: Request, res: Response) => {
    const services = registry.list();
    await health.checkMany(services);
    const views: ServiceView[] = services.map((s) => ({ ...s, ...health.get(s.name) }));
    ok(res, views);
  });

  /** 单个服务详情 */
  router.get('/services/:name', async (req: Request, res: Response) => {
    const s = registry.get(req.params.name as string);
    if (!s) return fail(res, 404, `服务不存在: ${req.params.name}`);
    const rt = await health.check(s);
    ok(res, { ...s, ...rt });
  });

  /** 注册服务 */
  router.post('/services', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as RegisterRequest;
    const nameRaw = String(body.name ?? '').trim();
    const name = Registry.normalizeName(nameRaw);

    if (!name || !Registry.isValidName(name)) {
      return fail(
        res,
        400,
        '注册名不合法：仅支持字母/数字/中划线/点，长度 1-64',
      );
    }
    const port = Number(body.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail(res, 400, '端口必须是 1-65535 的整数');
    }
    const host = (body.host ?? '127.0.0.1').trim();
    const protocol = body.protocol === 'https' ? 'https' : 'http';
    const path = body.path && body.path !== '/' ? `/${body.path.replace(/^\/+|\/+$/g, '')}` : undefined;
    const healthPath =
      body.healthPath && body.healthPath.trim()
        ? body.healthPath.trim().startsWith('/')
          ? body.healthPath.trim()
          : `/${body.healthPath.trim()}`
        : path && path !== '/' && path !== '/api'
          ? `${path}/health`
          : '/';
    const ttlMs = Number.isFinite(Number(body.ttlMs)) && Number(body.ttlMs) > 0 ? Math.floor(Number(body.ttlMs)) : 0;
    const source = body.source === 'manual' || body.source === 'cli' ? body.source : 'ai';

    const entry: RegisteredService = {
      name,
      host,
      port,
      protocol,
      path,
      healthPath,
      description: body.description?.trim() || undefined,
      // ★ 用户 2026-09-13: 注册时带上项目绝对路径与启动命令,
      //   面板上就能「VSCode 打开 / 复制路径 / 复制启动命令」, 不用再记端口和目录。
      workdir: body.workdir?.trim()
        ? resolvePath(body.workdir.trim().replace(/^~(?=\/|$)/, homedir()))
        : undefined,
      startCommand: body.startCommand?.trim() || undefined,
      source,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ttlMs,
    };

    const merged = registry.register(entry);
    // 注册后立刻做一次健康检查，让状态尽快可见
    health.check(merged).catch(() => undefined);
    ok(res, { ...merged, ...health.get(merged.name) });
  });

  /** 注销服务（仅从注册表移除，不杀进程） */
  router.delete('/services/:name', (req: Request, res: Response) => {
    const existed = registry.unregister(req.params.name as string);
    if (!existed) return fail(res, 404, `服务不存在: ${req.params.name}`);
    ok(res, { removed: true });
  });

  /** 终止/杀死服务：SIGTERM 优雅退出，SIGKILL 强制杀死 */
  router.post('/services/:name/kill', async (req: Request, res: Response) => {
    if (!opts.killEnabled) {
      return fail(res, 403, '服务端已禁用 kill 功能（KILL_ENABLED=false）');
    }
    const name = req.params.name as string;
    const s = registry.get(name);
    if (!s) return fail(res, 404, `服务不存在: ${name}`);

    const signal = req.body?.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM';
    const procs = await findProcessOnPort(s.port);
    if (procs.length === 0) {
      return fail(res, 404, `未找到占用端口 ${s.port} 的进程（服务可能已停止）`);
    }

    const results: KillResult[] = [];
    for (const p of procs) {
      try {
        killProcess(p.pid, signal);
        results.push({
          name,
          pid: p.pid,
          command: p.command,
          signal,
          ok: true,
          message: `已发送 ${signal} 至进程 ${p.pid}`,
        });
      } catch (err) {
        results.push({
          name,
          pid: p.pid,
          command: p.command,
          signal,
          ok: false,
          message: (err as Error).message,
        });
      }
    }

    if (signal === 'SIGKILL') {
      // 强制杀死后，从注册表移除（服务已不复存在）
      registry.unregister(name);
    }
    ok(res, { name, signal, results });
  });

  /** 查询端口占用情况（供 AI 注册前避让，或排查冲突） */
  router.get('/ports/:port', async (req: Request, res: Response) => {
    const port = Number(req.params.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail(res, 400, '端口必须是 1-65535 的整数');
    }
    const registered = registry.servicesOnPort(port);
    await health.checkMany(registered);
    const views: ServiceView[] = registered.map((s) => ({ ...s, ...health.get(s.name) }));
    const processes: ProcessInfo[] = await findProcessOnPort(port);
    const result: PortQueryResult = {
      port,
      used: views.length > 0 || processes.length > 0,
      services: views,
      processes,
    };
    ok(res, result);
  });

  /** 服务端运行信息 */
  router.get('/info', (_req: Request, res: Response) => {
    const services = registry.list();
    ok(res, {
      version: '0.1.0',
      name: 'HX-Webx Registry',
      serviceCount: services.length,
      killEnabled: opts.killEnabled,
      uptimeSec: Math.round(process.uptime()),
      startedAt: processStartTime,
      proxyPrefix: '/proxy',
      apiPrefix: '/api',
    });
  });

  return router;
}

let processStartTime = Date.now();
export function markStartedAt(t: number): void {
  processStartTime = t;
}
