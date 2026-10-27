/**
 * 内存中维护每个注册服务的运行时状态（在线与否、最近检查时间、连续失败次数），
 * 并做轻量健康检查去重（合并并发检查请求）。
 *
 * ## 为什么有"探测策略"（2026-10-11）
 *
 * 用户原话：「停止了的服务，他还会一直在后台在那里 ping 那个服务啊，服务都已经停止了。
 * 你 ping 有屁用啊，它包失败。」
 *
 * 实测（修复前）：停止态服务每 3s 被探活一轮，`failCount` 32 秒涨 16，面板上
 * 永远挂着"最近检查失败"。而这份探测数据**对看护判定毫无贡献**（看护只认 PID），
 * 纯粹是白耗连接 + 灌噪声。
 *
 * 所以探测频率改为**按运行态**决定，判据由装配处注入唯一一份（见 index.ts）：
 *   · 无托管记录（用户在终端手起的）→ 正常频率。这是面板"在线(非托管)"的唯一来源，不能省。
 *   · running / daemonized        → 正常频率。
 *   · stopped / failed            → **低频**且**不计失败**。低频是必需的：
 *     服务可能被用户在面板外重新拉起，完全不探会让它永远显示离线。
 */
import type { RegisteredService, ServiceRuntime } from './types.js';
import { checkHealth } from './processUtils.js';

/** 正常运行态下的探测冷却 */
export const CHECK_COOLDOWN_MS = 3000;

/**
 * 已停止 / 已失败服务的探测间隔。
 *
 * 取 60s 的理由：这类服务"再次可用"只有两条路径 —— 用户点面板「启动」（会立刻
 * 走 `check()` 单发复核），或在面板外手起（低频探测负责兜住，60s 的发现延迟可接受）。
 * 关键是不能再用 3s：那是 20 倍的无效连接。
 */
export const STOPPED_PROBE_MS = 60_000;

/**
 * 一个服务本轮该怎么探。
 *
 * 两件事必须分开表达，不能合成一个布尔：
 *   · `intervalMs` —— 多久探一次（`null` = 本轮直接复用上次结果）
 *   · `countFailures` —— 失败是否计入 `failCount`。
 *     **"已停止"不是"探测失败"** —— 混在一起就是用户看到的那串 1.4 万的假失败数。
 */
export interface ProbePolicy {
  intervalMs: number | null;
  countFailures: boolean;
}

/** 默认策略：正常频率、计失败。没装策略时行为与修复前一致（不改变默认语义） */
const DEFAULT_POLICY: ProbePolicy = { intervalMs: CHECK_COOLDOWN_MS, countFailures: true };

/** 只缓存「在线与否」这类运行态；托管字段每次由路由层现算（进程随时会死） */
type ProbedRuntime = Omit<ServiceRuntime, 'run' | 'name'>;

export class HealthMonitor {
  private states = new Map<string, ProbedRuntime>();
  private inFlight = new Map<string, Promise<boolean>>();

  constructor(private checkFn: (s: RegisteredService) => Promise<boolean> = (s) =>
    checkHealth(s.host, s.port, s.protocol, s.healthPath ?? '/')) {}

  /**
   * 装上探测策略（装配顺序见 index.ts：先建 runtime，再装策略）。
   *
   * 做成注入而不是在这里直接读 runtime：health 不该知道"托管记录"是什么，
   * 否则"什么算已停止"就会出现第二份判据（本仓栽过的形态）。
   */
  setProbePolicy(policy: (service: RegisteredService) => ProbePolicy): void {
    this.probePolicy = policy;
  }

  private probePolicy: (service: RegisteredService) => ProbePolicy = () => DEFAULT_POLICY;

  get(name: string): ProbedRuntime {
    return (
      this.states.get(name) ?? {
        online: false,
        lastCheckedAt: null,
        failCount: 0,
      }
    );
  }

  /** 清理已不存在的服务状态 */
  prune(names: Set<string>): void {
    for (const k of [...this.states.keys()]) {
      if (!names.has(k)) this.states.delete(k);
    }
  }

  /**
   * 检查单个服务 —— **单发调用，总是真探测，忽略间隔**。
   *
   * 用于"动作之后的立刻复核"（启动/停止/杀死后刷新卡片）：此时必须拿到最新结果，
   * 不能被冷却挡回旧值，否则面板刚启动完还显示离线。
   * 列表轮询与后台清扫请走 `checkMany`（带策略）。
   */
  async check(service: RegisteredService): Promise<ProbedRuntime> {
    return this.probe(service, this.probePolicy(service).countFailures);
  }

  /**
   * 按策略 + 冷却检查（`checkMany` 的每一路）。
   *
   * 冷却判据是"距上次真实探测不足 intervalMs 就复用上次结果"。
   * 早先这里多带了一个 `&& this.inFlight.has(name)`，导致**只有请求在飞时才复用**，
   * 而 UI 每 3s 轮询一次、冷却也是 3s —— 冷却实际上永不生效，每次都真探。
   */
  private async checkThrottled(service: RegisteredService): Promise<ProbedRuntime> {
    const prev = this.get(service.name);
    const policy = this.probePolicy(service);
    if (policy.intervalMs === null) return prev;
    if (prev.lastCheckedAt !== null && Date.now() - prev.lastCheckedAt < policy.intervalMs) {
      return prev;
    }
    return this.probe(service, policy.countFailures);
  }

  /** 真探测一次；带并发合并（同一服务的并发探测只发一个请求） */
  private async probe(service: RegisteredService, countFailures: boolean): Promise<ProbedRuntime> {
    const prev = this.get(service.name);
    if (!this.inFlight.has(service.name)) {
      const p = this.checkFn(service).catch(() => false);
      this.inFlight.set(service.name, p);
      p.finally(() => this.inFlight.delete(service.name)).catch(() => undefined);
      const ok = await p;
      const next: ProbedRuntime = {
        online: ok,
        lastCheckedAt: Date.now(),
        // 不计失败的运行态（已停止）恒为 0 —— 见 ProbePolicy.countFailures 的说明
        failCount: ok || !countFailures ? 0 : prev.failCount + 1,
      };
      this.states.set(service.name, next);
      return next;
    }
    const ok = await this.inFlight.get(service.name)!;
    return {
      online: ok,
      lastCheckedAt: Date.now(),
      failCount: ok || !countFailures ? 0 : prev.failCount + 1,
    };
  }

  /** 检查一组服务（并行）；走策略与冷却 —— 用于列表轮询与后台清扫 */
  async checkMany(services: RegisteredService[]): Promise<void> {
    await Promise.allSettled(
      services.map((s) => this.checkThrottled(s).catch(() => undefined)),
    );
  }
}
