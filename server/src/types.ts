/**
 * HX-Webx 共享类型定义（服务端 / 前端共用，保持结构一致）
 */

/** 服务注册信息 */
export interface RegisteredService {
  /** 注册名（唯一，小写字母/数字/中划线/点） */
  name: string;
  /** 服务端监听的地址：localhost / 127.0.0.1 / 局域网 IP 等 */
  host: string;
  /** 服务端口（1-65535） */
  port: number;
  /** 服务协议 */
  protocol: 'http' | 'https';
  /** 可选：根路径前缀，如 /api */
  path?: string;
  /** 可选：健康检查路径，如 /healthz */
  healthPath?: string;
  /** 可选：描述 */
  description?: string;
  /** 可选：源码/项目根目录的**绝对路径**（用于 VSCode 一键打开 / 复制路径） */
  workdir?: string;
  /** 可选：启动该服务的命令（在 workdir 下执行，如 "./run.sh start"） */
  startCommand?: string;
  /** 注册来源（ai / manual / cli） */
  source: 'ai' | 'manual' | 'cli';
  /** 创建时间（epoch ms） */
  createdAt: number;
  /** 最近更新时间（epoch ms） */
  updatedAt: number;
  /** 注册方自带的存活期限（ms），到期自动下线；0 表示长期有效 */
  ttlMs: number;
}

/** 附加动态状态（不落盘，由服务端实时计算） */
export interface ServiceRuntime {
  /** 注册名 */
  name: string;
  /** 当前是否在线（端口可连通） */
  online: boolean;
  /** 最近一次健康检查时间 */
  lastCheckedAt: number | null;
  /** 健康检查失败次数（连续） */
  failCount: number;
}

/** 对外展示的完整服务视图 */
export type ServiceView = RegisteredService & ServiceRuntime;

/** 注册请求体 */
export interface RegisterRequest {
  /** 注册名（必填，全局唯一） */
  name: string;
  /** 端口（必填） */
  port: number;
  /** 主机（默认 127.0.0.1） */
  host?: string;
  /** 协议（默认 http） */
  protocol?: 'http' | 'https';
  /** 根路径前缀（可选） */
  path?: string;
  /** 健康检查路径（可选，默认 / 或 /healthz） */
  healthPath?: string;
  /** 描述（可选） */
  description?: string;
  /** 项目根目录绝对路径（可选，用于 VSCode 打开） */
  workdir?: string;
  /** 启动命令（可选，在 workdir 下执行） */
  startCommand?: string;
  /** 注册来源 */
  source?: 'ai' | 'manual' | 'cli';
  /** 存活期限 ms，默认 0（长期） */
  ttlMs?: number;
}

/** 进程信息 */
export interface ProcessInfo {
  pid: number;
  command: string;
  args: string[];
  startedAt: number | null;
}

/** 统一 API 响应包装 */
export interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

/** 端口占用查询结果 */
export interface PortQueryResult {
  port: number;
  used: boolean;
  /** 占用该端口的服务（可能多个） */
  services: ServiceView[];
  /** 占用该端口的系统进程（可能为空） */
  processes: ProcessInfo[];
}

/** 终止/杀死结果 */
export interface KillResult {
  name: string;
  pid: number;
  command: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
}
