/**
 * 资源监控 API —— /api/ops/resources/*: 定时采样的当前值, 系统曲线, 单个服务曲线, 告警流水.
 *
 * 分层与其余路由一致: 这里只做 HTTP 语义, 采样与判据全在 resources.ts.
 * 与运维页 (routes/ops.ts) 分开的理由是数据形状完全不同: 那边是"动作流水",
 * 这边是"时间序列", 混进一个文件会让两套查询参数互相污染.
 *
 * 三条边界:
 *  1. 采样频率不给前端调: 3s 是服务端常量 (与健康检查同频), 做成可调会让
 *     "同一份判据只有一处"失效, 而且前端调快之后 /proc 读放大没有上限.
 *  2. 只读 + 两个显式动作: 立即采一轮 / 清空历史. 没有"改告警阈值"的接口,
 *     阈值是常量, 理由同上.
 *  3. 不复用 /api/ops/events: 资源曲线是数值序列, 事件流是文本流水,
 *     用事件流承载曲线等于每 3s 往 JSONL 追加一行 — 那会把审计日志刷成传感器.
 *
 * 决策见 .agents/notes/implemented/feature/2026-10-27-resource-monitor.md
 */
import { Router, type Request, type Response } from 'express';
import type { Registry } from '../registry.js';
import type { RuntimeStore } from '../runtime.js';
import {
  CPU_ALERT_PERCENT,
  MEM_ALERT_BYTES,
  RESOURCE_SAMPLE_MS,
  type ResourceAlert,
  type ResourceHistory,
  type ResourceMonitor,
  type ResourceSnapshot,
} from '../resources.js';
import type { ApiResponse } from '../types.js';

function ok<T>(res: Response, data: T): void {
  res.json({ ok: true, data } satisfies ApiResponse<T>);
}

function fail(res: Response, status: number, error: string): void {
  res.status(status).json({ ok: false, error } satisfies ApiResponse<never>);
}

export interface ResourceRow {
  name: string;
  /** 面板托管且当前在跑 (只有这类才会被采) */
  monitored: boolean;
  /** 托管根 PID (面板拉起的 nsenter 包装进程, 不是真正服务的 PID) */
  pid: number | null;
  /** 整棵进程树的进程数 (根 + 全部后代) */
  processes: number | null;
  memMB: number | null;
  cpuPercent: number | null;
  /** 接收速率 (字节/秒); 首个样本或流量不可用时 null */
  rxBps: number | null;
  /** 发送速率 (字节/秒) */
  txBps: number | null;
  /** 参与统计的 TCP socket 数 */
  sockets: number | null;
  /** 最近一次采到内存的内存占该服务告警阈值的比例 (面板画进度条用) */
  memRatio: number | null;
}

export interface ResourcesResponse {
  enabled: boolean;
  intervalMs: number;
  thresholds: { cpuPercent: number; memBytes: number };
  /** 已累积的样本数 (面板据此判断"曲线还没攒够") */
  samples: number;
  latestAt: number | null;
  /** 系统级当前值 */
  system: ResourceSnapshot | null;
  /** 流量统计是否可用 (缺 iproute2 时 false, 面板显示 不可用 而不是一排 0) */
  trafficAvailable: boolean;
  trafficReason?: string;
  /** 系统级时间序列 (最近 limit 个样本) */
  systemHistory: Array<{
    at: number;
    cpuPercent: number | null;
    memPercent: number;
    loadAverage: number | null;
    monitored: number;
    rxKBs: number | null;
    txKBs: number | null;
  }>;
  /** 逐服务当前值, 按内存降序 (谁在吃内存一眼看出来) */
  services: ResourceRow[];
  alerts: ResourceAlert[];
}

export interface ResourceRouterDeps {
  resources: ResourceMonitor;
  registry: Registry;
  runtime: RuntimeStore;
}

/** 毫秒数转成面板能读的一行字 (字节) */
function ratio(memBytes: number | null, threshold: number): number | null {
  if (memBytes === null || threshold <= 0) return null;
  return Math.round((memBytes / threshold) * 100) / 100;
}

export function createResourceRouter(deps: ResourceRouterDeps): Router {
  const { resources, registry, runtime } = deps;
  const router = Router();

  /** 资源总览: 当前值 + 系统曲线 + 逐服务表 + 告警 */
  router.get('/ops/resources', (req: Request, res: Response) => {
    const limitRaw = Number(req.query.limit ?? 240);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.round(limitRaw), 10), 1200) : 240;
    const latest = resources.latest();
    const rows: ResourceRow[] = [];
    const seen = new Set<string>();

    for (const svc of registry.list()) {
      const run = runtime.get(svc.name);
      const monitored = Boolean(run && run.state === 'running' && run.pid !== null && !run.daemonized);
      const sample = latest?.services[svc.name];
      if (!monitored && !sample) continue;
      seen.add(svc.name);
      const memBytes = sample?.memBytes ?? null;
      rows.push({
        name: svc.name,
        monitored,
        pid: run?.pid ?? null,
        processes: sample?.processes ?? null,
        memMB: memBytes === null ? null : Math.round(memBytes / 1024 / 1024),
        cpuPercent: sample?.cpuPercent ?? null,
        rxBps: sample?.rxBps ?? null,
        txBps: sample?.txBps ?? null,
        sockets: sample?.sockets ?? null,
        memRatio: ratio(memBytes, MEM_ALERT_BYTES),
      });
    }
    // 已经不在注册表里但样本还在的 (刚被移除) 也照旧显示, 否则图表会突然缺口
    for (const name of Object.keys(latest?.services ?? {})) {
      if (seen.has(name)) continue;
      const sample = latest!.services[name]!;
      rows.push({
        name,
        monitored: false,
        pid: null,
        processes: sample.processes ?? null,
        memMB: sample.memBytes === null ? null : Math.round(sample.memBytes / 1024 / 1024),
        cpuPercent: sample.cpuPercent,
        rxBps: sample.rxBps,
        txBps: sample.txBps,
        sockets: sample.sockets,
        memRatio: ratio(sample.memBytes, MEM_ALERT_BYTES),
      });
    }
    rows.sort((a, b) => (b.memMB ?? -1) - (a.memMB ?? -1) || a.name.localeCompare(b.name));

    const body: ResourcesResponse = {
      enabled: resources.running,
      intervalMs: resources.intervalMs ?? RESOURCE_SAMPLE_MS,
      thresholds: { cpuPercent: CPU_ALERT_PERCENT, memBytes: MEM_ALERT_BYTES },
      // 直接问样本数, 不构造一个 1200 元素的数组只为了取 length
      samples: resources.sampleCount(),
      latestAt: latest?.at ?? null,
      system: latest,
      trafficAvailable: latest?.trafficAvailable ?? true,
      trafficReason: latest?.trafficReason,
      systemHistory: resources.systemHistory(limit),
      services: rows,
      alerts: resources.alerts(50),
    };
    ok(res, body);
  });

  /** 单个服务的时间序列 (选中一行时拉) */
  router.get('/ops/resources/:name', (req: Request, res: Response) => {
    const name = String(req.params.name);
    const limitRaw = Number(req.query.limit ?? 240);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.round(limitRaw), 10), 1200) : 240;
    const history: ResourceHistory = resources.serviceHistory(name, limit);
    ok(res, history);
  });

  /** 立即采一轮 (与"立即巡检一轮"同一手法: 把周期动作变成一次可点验的动作) */
  router.post('/ops/resources/tick', async (_req: Request, res: Response) => {
    const snapshot = await resources.tick();
    if (!snapshot) return fail(res, 503, '资源监控已关闭 (HX_WEBX_RESOURCES=false) 或上一轮仍在采样');
    ok(res, { snapshot });
  });

  /**
   * 清空历史.
   *
   * 只清样本与告警, **不动注册表与运行态** —— 资源曲线是观测量,
   * 它不是任何动作的输入, 所以清掉不会让看护失去依据.
   */
  router.post('/ops/resources/reset', (_req: Request, res: Response) => {
    resources.reset();
    ok(res, { cleared: true });
  });

  return router;
}
