// Derived run state (data/runtime.json): which processes the panel started, their pid and log
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isProcessAlive } from './processUtils.js';
import type { ManagedRun, RunState } from './types.js';

/** Bumped only on an incompatible shape; an old file is then discarded rather than half read */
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
   * A run whose pid is gone at server start becomes stopped, never failed: a dead process found at boot
   * is not a crash the watchdog should answer. Pinned services are brought back by the boot pass instead
   */
  reconcile(selfPid = process.pid): string[] {
    const changed: string[] = [];
    for (const [name, run] of this.runs) {
      if (run.state !== 'running' && run.state !== 'failed') continue;
      // A unit run may have been restarted by systemd under a new pid; serviceUnits.ts reconciles it
      if (run.unit || run.daemonized || run.pid === null || run.pid === selfPid) continue;
      if (isProcessAlive(run.pid)) continue;
      this.runs.set(name, { ...run, state: 'stopped', pid: null, pgid: null, exitAt: run.exitAt ?? Date.now() });
      changed.push(name);
    }
    if (changed.length > 0) this.persist();
    return changed;
  }
}
