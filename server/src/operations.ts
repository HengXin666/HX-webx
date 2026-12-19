/**
 * Planned lifecycle operations (stop, restart, release) in flight, one per service
 * While one runs the watchdog leaves the service alone, so a planned exit never counts as a crash
 * See .agents/notes/implemented/feature/2026-12-19-graceful-release.md
 */
import { ServiceError } from './serviceError.js';

export type OperationKind = 'stop' | 'restart' | 'release';

export interface Operation {
  kind: OperationKind;
  startedAt: number;
}

/** A lock older than this is treated as leaked, so a hung operation cannot pause supervision forever */
export const OPERATION_MAX_MS = 30 * 60_000;

export class OperationLock {
  private ops = new Map<string, Operation>();

  get(name: string, now = Date.now()): Operation | undefined {
    const op = this.ops.get(name);
    if (op && now - op.startedAt > OPERATION_MAX_MS) {
      this.ops.delete(name);
      return undefined;
    }
    return op;
  }

  async run<T>(name: string, kind: OperationKind, fn: () => Promise<T>): Promise<T> {
    const busy = this.get(name);
    if (busy) throw new ServiceError(409, `${name} 正在进行计划操作 ${busy.kind}, 请等它结束`);
    this.ops.set(name, { kind, startedAt: Date.now() });
    try {
      return await fn();
    } finally {
      this.ops.delete(name);
    }
  }
}
