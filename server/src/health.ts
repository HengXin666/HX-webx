/**
 * 内存中维护每个注册服务的运行时状态（在线与否、最近检查时间、连续失败次数），
 * 并做轻量健康检查去重（合并并发检查请求）。
 */
import type { RegisteredService, ServiceRuntime } from './types.js';
import { checkHealth } from './processUtils.js';

const CHECK_COOLDOWN_MS = 3000;

/** 只缓存「在线与否」这类运行态；托管字段每次由路由层现算（进程随时会死） */
type ProbedRuntime = Omit<ServiceRuntime, 'run' | 'name'>;

export class HealthMonitor {
  private states = new Map<string, ProbedRuntime>();
  private inFlight = new Map<string, Promise<boolean>>();

  constructor(private checkFn: (s: RegisteredService) => Promise<boolean> = (s) =>
    checkHealth(s.host, s.port, s.protocol, s.healthPath ?? '/')) {}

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

  /** 检查单个服务；带冷却与并发合并 */
  async check(service: RegisteredService): Promise<ProbedRuntime> {
    const now = Date.now();
    const prev = this.get(service.name);
    if (
      prev.lastCheckedAt !== null &&
      now - prev.lastCheckedAt < CHECK_COOLDOWN_MS &&
      this.inFlight.has(service.name)
    ) {
      // 冷却期内且有在飞请求，直接复用
      return prev;
    }
    if (!this.inFlight.has(service.name)) {
      const p = this.checkFn(service).catch(() => false);
      this.inFlight.set(service.name, p);
      p.finally(() => this.inFlight.delete(service.name)).catch(() => undefined);
      const ok = await p;
      const next: ProbedRuntime = {
        online: ok,
        lastCheckedAt: Date.now(),
        failCount: ok ? 0 : prev.failCount + 1,
      };
      this.states.set(service.name, next);
      return next;
    }
    const ok = await this.inFlight.get(service.name)!;
    return {
      online: ok,
      lastCheckedAt: Date.now(),
      failCount: ok ? 0 : prev.failCount + 1,
    };
  }

  /** 检查一组服务（并行，限流） */
  async checkMany(services: RegisteredService[]): Promise<void> {
    await Promise.allSettled(
      services.map((s) => this.check(s).catch(() => undefined)),
    );
  }
}
