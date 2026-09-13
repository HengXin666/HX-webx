/** 与 server/src/types.ts 保持一致的共享类型（前端独立拷贝，避免跨包引用） */

export interface RegisteredService {
  name: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  /** 项目根目录绝对路径（用于 VSCode 一键打开） */
  workdir?: string;
  /** 启动命令（在 workdir 下执行） */
  startCommand?: string;
  source: 'ai' | 'manual' | 'cli';
  createdAt: number;
  updatedAt: number;
  ttlMs: number;
}

export interface ServiceRuntime {
  name: string;
  online: boolean;
  lastCheckedAt: number | null;
  failCount: number;
}

export type ServiceView = RegisteredService & ServiceRuntime;

export interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ProcessInfo {
  pid: number;
  command: string;
  args: string[];
  startedAt: number | null;
}

export interface PortQueryResult {
  port: number;
  used: boolean;
  services: ServiceView[];
  processes: ProcessInfo[];
}

export interface KillResult {
  name: string;
  pid: number;
  command: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
}

export interface RegisterRequest {
  name: string;
  port: number;
  host?: string;
  protocol?: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  /** 项目根目录绝对路径（可选） */
  workdir?: string;
  /** 启动命令（可选，在 workdir 下执行） */
  startCommand?: string;
  source?: 'ai' | 'manual' | 'cli';
  ttlMs?: number;
}

export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  killEnabled: boolean;
  uptimeSec: number;
  startedAt: number;
  proxyPrefix: string;
  apiPrefix: string;
}
