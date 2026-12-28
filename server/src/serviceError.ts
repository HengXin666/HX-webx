// Errors that carry an HTTP status from the lifecycle layer to the routes
import type { PortHolder } from './portGuard.js';

export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

/** A declared port is held by a process the service does not own; launching would only crash-loop */
export class PortConflictError extends ServiceError {
  constructor(
    readonly service: string,
    readonly holders: PortHolder[],
  ) {
    super(409, `${service} 的端口被其它进程占用, 已拒绝启动: ${describeHolders(holders)}`);
    this.name = 'PortConflictError';
  }
}

export function describeHolders(holders: PortHolder[]): string {
  return holders.map((h) => `端口 ${h.port} <- PID ${h.pid} (${h.cmdline || h.command || '未知命令'})`).join('; ');
}
