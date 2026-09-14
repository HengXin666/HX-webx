import { Router, type Request, type Response } from 'express';
import { homedir } from 'node:os';
// 起别名: 本文件里 `path` 已被用作服务的"根路径前缀"变量, 不能占用该名字
import { resolve as resolvePath } from 'node:path';
import { Registry } from '../registry.js';
import { HealthMonitor } from '../health.js';
import { ServiceControl, ServiceError } from '../serviceControl.js';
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

/** 业务层抛出的带状态码错误统一转成响应；其余按 500 处理 */
function failFromError(res: Response, err: unknown): void {
  if (err instanceof ServiceError) return fail(res, err.status, err.message);
  fail(res, 500, (err as Error).message);
}

export interface ApiOptions {
  killEnabled: boolean;
  dataDir: string;
}

export function createApiRouter(
  registry: Registry,
  health: HealthMonitor,
  control: ServiceControl,
  opts: ApiOptions,
): Router {
  const router = Router();

  /** 组装一个服务的完整视图（运行态 + 健康检查） */
  const viewOf = (s: RegisteredService, online: boolean): ServiceView => ({
    ...s,
    ...health.get(s.name),
    run: control.buildRunView(s, online),
  });

  /** 服务列表（含实时在线状态与面板托管运行态） */
  router.get('/services', async (_req: Request, res: Response) => {
    const services = registry.list();
    await health.checkMany(services);
    const views: ServiceView[] = services.map((s) => viewOf(s, health.get(s.name).online));
    ok(res, views);
  });

  /** 单个服务详情 */
  router.get('/services/:name', async (req: Request, res: Response) => {
    const s = registry.get(req.params.name as string);
    if (!s) return fail(res, 404, `服务不存在: ${req.params.name}`);
    const rt = await health.check(s);
    ok(res, viewOf(s, rt.online));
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
      // ★ 用户 2026-09-14: 这两个字段现在【会被真的执行】—— 面板「启动」按钮
      //   就在 workdir 下跑 startCommand（见 serviceControl.ts）。
      workdir: body.workdir?.trim()
        ? resolvePath(body.workdir.trim().replace(/^~(?=\/|$)/, homedir()))
        : undefined,
      startCommand: body.startCommand?.trim() || undefined,
      // ★ 用户 2026-09-14: 卡片上要显示服务自己的图标。
      //   这里存的是【可选覆盖值】, 不填时由 favicon.ts 自动发现。
      icon: body.icon?.trim() || undefined,
      source,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ttlMs,
    };

    const merged = registry.register(entry);
    // 注册后立刻做一次健康检查，让状态尽快可见
    health.check(merged).catch(() => undefined);
    ok(res, viewOf(merged, health.get(merged.name).online));
  });

  /** 注销服务（仅从注册表移除，不杀进程） */
  router.delete('/services/:name', (req: Request, res: Response) => {
    const name = req.params.name as string;
    const existed = registry.unregister(name);
    if (!existed) return fail(res, 404, `服务不存在: ${name}`);
    // 进程已死的托管记录一并清掉；还活着的保留，用户仍能从面板停掉它
    const { orphanRunning } = control.onUnregistered(name);
    ok(res, {
      removed: true,
      orphanRunning,
      hint: orphanRunning
        ? '注册项已移除，但进程仍在运行；托管记录已保留，重新注册同名服务即可继续「停止」'
        : undefined,
    });
  });

  /**
   * 启动服务（★ 用户 2026-09-14 新增）
   * 在服务注册的 workdir 下执行 startCommand；端口占用 / 未配命令 / 已在运行都明确拒绝。
   */
  router.post('/services/:name/start', async (req: Request, res: Response) => {
    const name = req.params.name as string;
    const s = registry.get(name);
    if (!s) return fail(res, 404, `服务不存在: ${name}`);
    try {
      const result = await control.start(s);
      health.check(s).catch(() => undefined);
      ok(res, result);
    } catch (err) {
      failFromError(res, err);
    }
  });

  /**
   * 停止服务（★ 用户 2026-09-14 新增）
   * 只终止【面板自己启动的】进程组；手工起的服务不在托管记录里，会明确拒绝。
   * SIGTERM 优雅（默认），SIGKILL 直接强杀。保留注册（要彻底清掉用 /kill）。
   */
  router.post('/services/:name/stop', async (req: Request, res: Response) => {
    const name = req.params.name as string;
    const s = registry.get(name);
    if (!s) return fail(res, 404, `服务不存在: ${name}`);
    const signal = req.body?.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM';
    try {
      const result = await control.stop(s, signal);
      health.check(s).catch(() => undefined);
      ok(res, result);
    } catch (err) {
      failFromError(res, err);
    }
  });

  /** 查看服务日志（★ 用户 2026-09-14 新增）：面板托管的日志落盘在 data/logs/<name>.log */
  router.get('/services/:name/logs', (req: Request, res: Response) => {
    const name = req.params.name as string;
    if (!registry.get(name)) return fail(res, 404, `服务不存在: ${name}`);
    const tail = Number(req.query.tail ?? 200);
    ok(res, control.logs(name, Number.isFinite(tail) ? tail : 200));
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
    const views: ServiceView[] = registered.map((s) => viewOf(s, health.get(s.name).online));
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
    const host = control.host;
    ok(res, {
      version: '0.2.0',
      name: 'HX-Webx Registry',
      serviceCount: services.length,
      killEnabled: opts.killEnabled,
      // 启动/停止与 kill 共用同一个开关（见 docs/DECISIONS.md）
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
