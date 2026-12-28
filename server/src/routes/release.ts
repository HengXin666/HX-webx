// POST /api/services/:name/restart and /release; see .agents/notes/implemented/feature/2026-12-19-graceful-release.md
import { Router, type Request, type Response } from 'express';
import { DeployFieldError, parseCommand, parseEnv, parseTimeout } from '../deployFields.js';
import type { HealthMonitor } from '../health.js';
import type { Registry } from '../registry.js';
import type { Releaser } from '../release.js';
import { PortConflictError, ServiceError, type ServiceControl } from '../serviceControl.js';
import type { ApiResponse, CanarySpec, ReleaseRequest } from '../types.js';

function fail(res: Response, status: number, error: string, data?: unknown): void {
  res.status(status).json({ ok: false, error, ...(data ? { data } : {}) } satisfies ApiResponse<unknown>);
}

function failFrom(res: Response, err: unknown): void {
  if (err instanceof PortConflictError) return fail(res, 409, err.message, { holders: err.holders });
  if (err instanceof ServiceError) return fail(res, err.status, err.message);
  if (err instanceof DeployFieldError) return fail(res, 400, err.message);
  fail(res, 500, (err as Error).message);
}

function parseOverlay(raw: unknown): ReleaseRequest['env'] {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new DeployFieldError('env 必须是 { 变量名: 字符串 | null } 对象');
  const entries = Object.entries(raw as Record<string, unknown>);
  const set = parseEnv(Object.fromEntries(entries.filter(([, v]) => v !== null))) ?? {};
  const out: Record<string, string | null> = { ...set };
  for (const [k, v] of entries) if (v === null) out[k] = null;
  return out;
}

function parseCanary(raw: unknown): CanarySpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new DeployFieldError('canary 必须是对象');
  const c = raw as Record<string, unknown>;
  if (c.healthUrl !== undefined && (typeof c.healthUrl !== 'string' || !/^https?:\/\//.test(c.healthUrl))) {
    throw new DeployFieldError('canary.healthUrl 必须是 http(s) 地址, 可含 {port}');
  }
  const port = c.port === undefined ? undefined : Number(c.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    throw new DeployFieldError('canary.port 必须是 1-65535 的整数');
  return {
    command: c.command === undefined ? undefined : parseCommand('canary.command', c.command),
    env: c.env === undefined ? undefined : parseEnv(c.env),
    healthUrl: c.healthUrl as string | undefined,
    timeoutMs: c.timeoutMs === undefined ? undefined : parseTimeout('canary.timeoutMs', c.timeoutMs, 500),
    port,
  };
}

export function parseReleaseRequest(body: Record<string, unknown>): ReleaseRequest {
  const opt = <T>(key: string, parse: (raw: unknown) => T): T | undefined => (body[key] === undefined ? undefined : parse(body[key]));
  return {
    command: opt('command', (raw) => parseCommand('command', raw)),
    prepare: opt('prepare', (raw) => parseCommand('prepare', raw)),
    preStart: opt('preStart', (raw) => parseCommand('preStart', raw)),
    canary: parseCanary(body.canary),
    env: parseOverlay(body.env),
    rollbackCommand: opt('rollbackCommand', (raw) => parseCommand('rollbackCommand', raw)),
    stopTimeoutMs: opt('stopTimeoutMs', (raw) => parseTimeout('stopTimeoutMs', raw, 0)),
    readyTimeoutMs: opt('readyTimeoutMs', (raw) => parseTimeout('readyTimeoutMs', raw, 500)),
    settleMs: opt('settleMs', (raw) => parseTimeout('settleMs', raw, 0)),
  };
}

export function createReleaseRouter(deps: {
  releaser: Releaser;
  control: ServiceControl;
  registry: Registry;
  health: HealthMonitor;
}): Router {
  const { releaser, control, registry, health } = deps;
  const router = Router();

  router.post('/services/:name/restart', async (req: Request, res: Response) => {
    const svc = registry.get(String(req.params.name));
    if (!svc) return fail(res, 404, `服务不存在: ${req.params.name}`);
    try {
      const result = await control.restart(svc);
      health.check(svc).catch(() => undefined);
      res.json({ ok: true, data: result });
    } catch (err) {
      failFrom(res, err);
    }
  });

  router.post('/services/:name/release', async (req: Request, res: Response) => {
    const svc = registry.get(String(req.params.name));
    if (!svc) return fail(res, 404, `服务不存在: ${req.params.name}`);
    try {
      const result = await releaser.release(svc, parseReleaseRequest((req.body ?? {}) as Record<string, unknown>));
      health.check(svc).catch(() => undefined);
      const failed = result.steps.find((s) => !s.ok);
      res.status(result.ok ? 200 : 502).json({
        ok: result.ok,
        data: result,
        ...(failed ? { error: `发布失败于 ${failed.step}: ${failed.message}` } : {}),
      });
    } catch (err) {
      failFrom(res, err);
    }
  });

  return router;
}
