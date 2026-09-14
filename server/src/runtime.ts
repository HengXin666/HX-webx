/**
 * 运行态存储 —— 「谁被面板启动过、PID 是多少、日志在哪」。
 *
 * 为什么单独一个文件（用户 2026-09-14 拍板）：
 * - `registry.json` 是【声明】（手工/AI 登记的服务配置），`runtime.json` 是【派生状态】，
 *   两者生命周期不同：注册表要长期保留，运行态每次重启都得重新对账。
 * - 派生状态带 `version` 身份：版本对不上就整份丢弃重建，绝不拿旧结构硬读
 *   （否则升级后会出现「字段半新半旧」的幽灵状态）。
 *
 * 重启对账（reconcile）：进程是外部的 OS 资源，服务端重启后 PID 可能已经没了，
 * 也可能被系统回收给了别的进程。这里只按「PID 还活着吗」判定，活不了就回落
 * 到 stopped / failed —— 宁可显示"不知道"，也不假装服务还在跑。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isProcessAlive } from './processUtils.js';
import type { ManagedRun, RunState } from './types.js';

/** 运行态版本：结构变了就 +1，旧文件会被直接丢弃重建 */
export const RUNTIME_VERSION = 1;

interface FileShape {
  version: number;
  updatedAt: number;
  runs: Record<string, ManagedRun>;
}

export class RuntimeStore {
  private file: string;
  private tmpFile: string;
  private runs = new Map<string, ManagedRun>();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'runtime.json');
    this.tmpFile = `${this.file}.tmp`;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as FileShape;
      if (raw.version !== RUNTIME_VERSION) {
        console.warn(
          `[runtime] 版本不符 (${raw.version} != ${RUNTIME_VERSION})，丢弃重建运行态`,
        );
        return;
      }
      for (const [name, run] of Object.entries(raw.runs ?? {})) {
        if (run && Number.isFinite(run.startedAt)) this.runs.set(name, run);
      }
    } catch (err) {
      console.warn('[runtime] 读取失败（将重建）:', (err as Error).message);
    }
  }

  private persist(): void {
    try {
      const payload: FileShape = {
        version: RUNTIME_VERSION,
        updatedAt: Date.now(),
        runs: Object.fromEntries(this.runs),
      };
      writeFileSync(this.tmpFile, JSON.stringify(payload, null, 2), 'utf-8');
      renameSync(this.tmpFile, this.file);
    } catch (err) {
      console.error('[runtime] 落盘失败:', (err as Error).message);
    }
  }

  get(name: string): ManagedRun | undefined {
    return this.runs.get(name);
  }

  set(name: string, run: ManagedRun): void {
    this.runs.set(name, run);
    this.persist();
  }

  patch(name: string, patch: Partial<ManagedRun>): ManagedRun | undefined {
    const prev = this.runs.get(name);
    if (!prev) return undefined;
    const next = { ...prev, ...patch };
    this.runs.set(name, next);
    this.persist();
    return next;
  }

  remove(name: string): void {
    if (this.runs.delete(name)) this.persist();
  }

  list(): Array<[string, ManagedRun]> {
    return [...this.runs.entries()];
  }

  /**
   * 对账：把已经不存在的 PID 从 running 改判为 stopped / failed。
   * 返回被改判的条目，供调用方打日志。
   */
  reconcile(selfPid = process.pid): string[] {
    const changed: string[] = [];
    for (const [name, run] of this.runs) {
      if (run.state !== 'running') continue;
      if (run.daemonized) continue; // 守护化进程没有可查的 PID，由健康检查反映
      if (run.pid === null) continue;
      if (run.pid === selfPid) continue;
      if (isProcessAlive(run.pid)) continue;
      const next: ManagedRun = {
        ...run,
        state: run.stopRequested ? 'stopped' : 'failed',
        exitAt: Date.now(),
      };
      this.runs.set(name, next);
      changed.push(name);
    }
    if (changed.length > 0) this.persist();
    return changed;
  }
}
