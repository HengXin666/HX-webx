/**
 * HX-Webx 共享类型定义（服务端 / 前端共用，保持结构一致）
 *
 * 前端有一份独立拷贝（web/src/types.ts），改这里记得同步；
 * 这是已知的重复，换来前端不跨包引用源码。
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
  /** 可选：源码/项目根目录的**绝对路径**（用于 VSCode 一键打开 / 面板启动的 cwd） */
  workdir?: string;
  /** 可选：启动该服务的命令（在 workdir 下执行；面板「启动」按钮就跑它） */
  startCommand?: string;
  /**
   * 可选：服务图标的地址（绝对 URL 或相对该服务的路径）。
   * 不填时服务端自动发现（manifest → link rel=icon → /favicon.ico → og:image），
   * 见 server/src/favicon.ts。
   */
  icon?: string;
  /** 注册来源（ai / manual / cli） */
  source: 'ai' | 'manual' | 'cli';
  /** 创建时间（epoch ms） */
  createdAt: number;
  /** 最近更新时间（epoch ms） */
  updatedAt: number;
  /** 注册方自带的存活期限（ms），到期自动下线；0 表示长期有效 */
  ttlMs: number;
}

/** 托管运行状态（派生状态，不是声明） */
export type RunState = 'running' | 'stopped' | 'failed';

/**
 * 面板托管的一次运行记录 —— 落盘 `data/runtime.json`。
 * 只记「这个进程是面板拉起来的」，手工在终端起的服务不会被记录（也不该被面板杀）。
 */
export interface ManagedRun {
  /** 面板启动的进程 PID；命令自行守护化（fork 后退出）时为 null */
  pid: number | null;
  /** 进程组 ID（= 会话首进程 PID），停止时整组一起杀 */
  pgid: number | null;
  /** 启动时间（epoch ms） */
  startedAt: number;
  /** 日志文件绝对路径 */
  logFile: string;
  /** 实际执行的启动命令 */
  command: string;
  /** 启动通道（host / container-nsenter） */
  mode: string;
  state: RunState;
  /** 退出时间（epoch ms） */
  exitAt?: number;
  /** 是我们主动停的（用于区分「正常停止」与「异常退出」） */
  stopRequested?: boolean;
  /** 命令 fork 后自身退出、但端口已在监听 */
  daemonized?: boolean;
}

/**
 * 运行态视图（列表/卡片用）：`managed` 区分「面板托管的」与「只是注册了但没托管」。
 * 未托管时 state 为 `unmanaged` —— 面板显示"未托管"，而不是武断地显示"已停止"。
 */
export interface RunView {
  managed: boolean;
  state: RunState | 'unmanaged';
  pid: number | null;
  startedAt: number | null;
  uptimeSec: number | null;
  logFile: string | null;
  mode: string | null;
  command: string | null;
  daemonized: boolean;
  /** 现在能不能点「启动」 */
  canStart: boolean;
  /** 现在能不能点「停止」 */
  canStop: boolean;
  /** 不能启动的原因（端口被占 / 没配命令 / 环境不支持…） */
  startBlockedReason?: string;
  /** 不能停止的原因 */
  stopBlockedReason?: string;
  /** 运行中断的提示（如进程已消失、命令自行守护化） */
  note?: string;
  /** 日志末尾若干行，便于卡片/弹窗免二次请求 */
  recentLog: string;
}

/** 附加动态状态（不落盘，由服务端实时计算） */
export interface ServiceRuntime {
  /** 注册名 */
  name: string;
  /** 当前是否在线（托管进程按 PID 判活，未托管走 HTTP 健康检查） */
  online: boolean;
  /** 最近一次健康检查时间 */
  lastCheckedAt: number | null;
  /** 健康检查失败次数（连续） */
  failCount: number;
  /** 面板托管运行态 */
  run: RunView;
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
  /** 项目根目录绝对路径（可选，面板启动时的 cwd） */
  workdir?: string;
  /** 启动命令（可选，在 workdir 下执行；配了才能在面板一键启动） */
  startCommand?: string;
  /** 图标地址（可选，覆盖自动发现的结果） */
  icon?: string;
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

/**
 * 启动结果（POST /api/services/:name/start）。
 *
 * 注意 `online` 与 `warning`：命令可能在端口就绪【之前】就退出（比如配置错误），
 * 这时 `ok:true` 但 `online:false` + `warning` 说明情况，前端据此提示而不是假装成功。
 */
export interface LaunchResult {
  name: string;
  pid: number;
  mode: string;
  logFile: string;
  startedAt: number;
  /** 启动后端口是否在宽限期内就绪 */
  online: boolean;
  /** 从 spawn 到端口就绪耗时（ms）；没就绪为 null */
  readyMs: number | null;
  warning?: string;
  /** 启动瞬间的日志尾巴，失败时直接给前端看 */
  logTail: string;
}

/** 停止结果（POST /api/services/:name/stop） */
export interface StopResult {
  name: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
  /** 被终止的进程组/PID */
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

/** 服务端运行信息（GET /api/info） */
export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  /** 终止/杀死 开关（KILL_ENABLED） */
  killEnabled: boolean;
  /** 面板启动/停止 开关（与 killEnabled 同一个开关，见 docs/DECISIONS.md） */
  launchEnabled: boolean;
  /** 启动通道：host / container-nsenter / unavailable */
  execMode: string;
  /** 通道说明（人话） */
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
