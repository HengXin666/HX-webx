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
 *
 * ★ 2026-10-04：`ManagedRun` 新增可选的 `respawn`（看护状态）。
 * 旧记录读出来时它不存在 —— 那不代表"看护被关"，而代表"这条记录早于看护功能"，
 * 所以判定侧用 `adoptedRespawn()` 把这类记录**直接纳入看护**（见 supervisor.ts），
 * 而不是当成"用户没开"。
 * 服务端重启仍会清掉连崩计数（内存态的派生状态）：跨重启记住计数要另存一份状态文件，
 * 而那正是本仓已经踩过的"同一事实两处落盘"（曾经发生在 autostart.json 上）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isProcessAlive } from './processUtils.js';
import type { ManagedRun, RunState } from './types.js';

/**
 * 运行态版本：**结构不兼容**时才 +1，旧文件会被直接丢弃重建。
 *
 * v2 (2026-10-04 看护) **刻意没有升版本**：新增的 `respawn` 是可选字段，
 * 旧文件按新代码读出来完全成立（就是"还没有看护状态"），而升版本的代价是
 * **整份丢弃**现有托管记录 —— 用户当前在面板上能停的那些进程会立刻失去可停能力。
 * 版本号存在的意义是挡住"字段半新半旧的幽灵状态"，加一个可选字段产生不了那种状态。
 * 决策见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
 */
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
      const now = Date.now();
      const next: ManagedRun = {
        ...run,
        state: run.stopRequested ? 'stopped' : 'failed',
        exitAt: now,
        // 打上"这是启动对账发现的、不是看护亲眼看它崩的"标记（见 ManagedRun.bootRecoveredAt）。
        // 没有它，一次容器重建就会被记成一轮服务崩溃，三次重建足以让好服务被熔断停用。
        ...(run.stopRequested ? {} : { bootRecoveredAt: now }),
      };
      this.runs.set(name, next);
      changed.push(name);
    }
    if (changed.length > 0) this.persist();
    return changed;
  }
}
