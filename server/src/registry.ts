import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { RegisteredService, ServiceView } from './types.js';

const SERVICE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function sanitizeName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-zA-Z0-9._-]+/g, '-');
}

/**
 * 注册中心存储：注册信息 JSON 落盘（data/registry.json），
 * 进程信息与在线状态为运行时实时计算，不落盘。
 */
export class Registry {
  private file: string;
  private tmpFile: string;
  private services = new Map<string, RegisteredService>();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'registry.json');
    this.tmpFile = `${this.file}.tmp`;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as {
        services: RegisteredService[];
      };
      for (const s of raw.services ?? []) {
        if (s && typeof s.name === 'string' && Number.isFinite(s.port)) {
          this.services.set(s.name, s);
        }
      }
    } catch (err) {
      console.warn('[registry] 读取注册表失败（将重建）:', (err as Error).message);
    }
  }

  private persist(): void {
    try {
      const payload = JSON.stringify(
        { version: 1, updatedAt: Date.now(), services: [...this.services.values()] },
        null,
        2,
      );
      writeFileSync(this.tmpFile, payload, 'utf-8');
      renameSync(this.tmpFile, this.file);
    } catch (err) {
      console.error('[registry] 落盘失败:', (err as Error).message);
    }
  }

  /** 校验注册名合法性 */
  static isValidName(name: string): boolean {
    return SERVICE_NAME_RE.test(name);
  }

  /** 规范化注册名 */
  static normalizeName(name: string): string {
    return sanitizeName(name);
  }

  /** 注册 / 更新服务 */
  register(entry: RegisteredService): RegisteredService {
    const prev = this.services.get(entry.name);
    const merged: RegisteredService = {
      ...(prev ?? {}),
      ...entry,
      name: entry.name,
      createdAt: prev?.createdAt ?? entry.createdAt,
      updatedAt: Date.now(),
    };
    this.services.set(merged.name, merged);
    this.persist();
    return merged;
  }

  /** 删除服务（仅从注册表移除，不杀进程） */
  unregister(name: string): boolean {
    const existed = this.services.delete(name);
    if (existed) this.persist();
    return existed;
  }

  get(name: string): RegisteredService | undefined {
    return this.services.get(name);
  }

  getByNamePattern(pattern: string): RegisteredService | undefined {
    const p = pattern.toLowerCase();
    if (this.services.has(p)) return this.services.get(p);
    for (const s of this.services.values()) {
      if (s.name.includes(p) || (s.description ?? '').toLowerCase().includes(p)) {
        return s;
      }
    }
    return undefined;
  }

  /** 是否已有同名服务 */
  has(name: string): boolean {
    return this.services.has(name);
  }

  /** 指定端口是否已被注册（排除某名字） */
  isPortRegistered(port: number, excludeName?: string): boolean {
    for (const s of this.services.values()) {
      if (s.port === port && s.name !== excludeName) return true;
    }
    return false;
  }

  /** 找出占用某端口的所有服务 */
  servicesOnPort(port: number): RegisteredService[] {
    return [...this.services.values()].filter((s) => s.port === port);
  }

  list(): RegisteredService[] {
    return [...this.services.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** 剔除过期 TTL 服务，返回被移除的名字 */
  sweepExpired(now = Date.now()): string[] {
    const expired: string[] = [];
    for (const [name, s] of this.services) {
      if (s.ttlMs > 0 && now - s.updatedAt > s.ttlMs) {
        this.services.delete(name);
        expired.push(name);
      }
    }
    if (expired.length > 0) this.persist();
    return expired;
  }

  /** 合并出视图（runtime 状态由调用方注入） */
  views(runtimeOf: (name: string) => ServiceRuntimeLike): ServiceView[] {
    return this.list().map((s) => {
      const rt = runtimeOf(s.name);
      return { ...s, ...rt };
    });
  }
}

export interface ServiceRuntimeLike {
  online: boolean;
  lastCheckedAt: number | null;
  failCount: number;
}
