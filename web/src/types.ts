/** 与 server/src/types.ts 保持一致的共享类型（前端独立拷贝，避免跨包引用） */

export interface RegisteredService {
  name: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  /** 项目根目录绝对路径（用于 VSCode 一键打开 + 面板启动的 cwd） */
  workdir?: string;
  /** 启动命令（在项目路径下执行；面板「启动」按钮就跑它） */
  startCommand?: string;
  /** 图标地址（可选覆盖；不填由服务端自动发现） */
  icon?: string;
  source: 'ai' | 'manual' | 'cli';
  createdAt: number;
  updatedAt: number;
  ttlMs: number;
}

/** 托管运行状态 */
export type RunState = 'running' | 'stopped' | 'failed';

/** 运行态视图（面板展示用） */
export interface RunView {
  /** 是否由面板启动（未托管的只有注册信息，没有运行态） */
  managed: boolean;
  state: RunState | 'unmanaged';
  pid: number | null;
  startedAt: number | null;
  uptimeSec: number | null;
  logFile: string | null;
  mode: string | null;
  command: string | null;
  daemonized: boolean;
  canStart: boolean;
  canStop: boolean;
  startBlockedReason?: string;
  stopBlockedReason?: string;
  /** 运行中断的提示（进程已消失 / 命令自行守护化…） */
  note?: string;
  /** 日志末尾若干行（卡片直接显示，避免再发一次请求） */
  recentLog: string;
}

export interface ServiceRuntime {
  name: string;
  online: boolean;
  lastCheckedAt: number | null;
  failCount: number;
  run: RunView;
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
  workdir?: string;
  startCommand?: string;
  /** 图标地址（可选覆盖自动发现的结果） */
  icon?: string;
  source?: 'ai' | 'manual' | 'cli';
  ttlMs?: number;
}

/** 启动结果（POST /api/services/:name/start） */
export interface LaunchResult {
  name: string;
  pid: number;
  mode: string;
  logFile: string;
  startedAt: number;
  online: boolean;
  readyMs: number | null;
  warning?: string;
  logTail: string;
}

/** 停止结果（POST /api/services/:name/stop） */
export interface StopResult {
  name: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
  killedPids: number[];
}

/** 日志响应（GET /api/services/:name/logs） */
export interface LogResult {
  name: string;
  logFile: string | null;
  exists: boolean;
  size: number;
  truncated: boolean;
  content: string;
}

export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  killEnabled: boolean;
  /** 面板启动/停止是否可用（与 killEnabled 同一个开关） */
  launchEnabled: boolean;
  /** 启动通道：host / container-nsenter / unavailable */
  execMode: string;
  execDetail: string;
  execReason?: string;
  hostPid: number;
  hostUid: number;
  hostGid: number;
  hostHome: string;
  dataDir: string;
  uptimeSec: number;
  startedAt: number;
  proxyPrefix: string;
  apiPrefix: string;
}
