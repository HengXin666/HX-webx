// /api/ports: the address book of every listening port and registered service, plus allocation
import { Router, type Request, type Response } from 'express';
import type { HealthMonitor } from '../health.js';
import type { ServiceControl } from '../serviceControl.js';
import type { Registry } from '../registry.js';
import { DEFAULT_PORTS, allocatePort, listListeners, portRange } from '../portAlloc.js';
import { findProcessOnPort } from '../processUtils.js';
import { projectOf } from '../project.js';
import type { PortQueryResult } from '../types.js';
import { fail, failFromError, ok } from './http.js';

export interface PortRow {
  port: number;
  /** Something answers on the port right now */
  listening: boolean;
  address: string | null;
  pid: number | null;
  process: string | null;
  /** Registered service on this port; absent means an external listener */
  service: string | null;
  project: string | null;
  /** A framework default that should be alienated to a high port */
  isDefault: boolean;
  inRange: boolean;
}

export interface PortsView {
  range: [number, number];
  /** Ports of the range that are taken */
  rangeUsed: number;
  rows: PortRow[];
}

export function createPortsRouter(deps: { registry: Registry; health: HealthMonitor; control: ServiceControl }): Router {
  const { registry, health, control } = deps;
  const router = Router();

  router.get('/ports', async (_req: Request, res: Response) => {
    const [lo, hi] = portRange();
    const listeners = await listListeners();
    const byPort = new Map(registry.list().map((s) => [s.port, s]));
    const ports = new Set([...listeners.map((l) => l.port), ...byPort.keys()]);
    const lmap = new Map(listeners.map((l) => [l.port, l]));
    const rows: PortRow[] = [...ports]
      .sort((a, b) => a - b)
      .map((port) => {
        const l = lmap.get(port);
        const s = byPort.get(port);
        return {
          port,
          listening: Boolean(l),
          address: l?.address ?? null,
          pid: l?.pid ?? null,
          process: l?.process ?? null,
          service: s?.name ?? null,
          project: s ? projectOf(control.host, s) : null,
          isDefault: DEFAULT_PORTS.has(port),
          inRange: port >= lo && port <= hi,
        };
      });
    ok(res, { range: [lo, hi], rangeUsed: rows.filter((r) => r.inRange).length, rows } satisfies PortsView);
  });

  /** Sticky: a registered name gets its own port back */
  router.post('/ports/allocate', async (req: Request, res: Response) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().toLowerCase() : '';
    const existing = name ? registry.get(name) : undefined;
    if (existing) return ok(res, { port: existing.port, sticky: true });
    try {
      ok(res, { port: await allocatePort(registry), sticky: false });
    } catch (err) {
      failFromError(res, err);
    }
  });

  router.get('/ports/:port', async (req: Request, res: Response) => {
    const port = Number(req.params.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail(res, 400, '端口必须是 1-65535 的整数');
    const registered = registry.servicesOnPort(port);
    await health.checkMany(registered);
    const services = registered.map((s) => ({
      ...s,
      ...health.get(s.name),
      project: projectOf(control.host, s),
      run: control.buildRunView(s, health.get(s.name).online),
    }));
    const processes = await findProcessOnPort(port);
    ok(res, { port, used: services.length > 0 || processes.length > 0, services, processes } satisfies PortQueryResult);
  });

  return router;
}
