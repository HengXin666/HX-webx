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
  /** 基建级服务：连崩也不自动停用看护，改为无限退避重试（2026-10-05） */
  critical?: boolean;
}

/** 托管运行状态 */
export type RunState = 'running' | 'stopped' | 'failed' | 'degraded';

/**
 * 崩溃看护状态（与 server/src/types.ts 的 RespawnState 对齐）。
 *
 * 面板上要用到的三件事：**开没开**（enabled）、**救过几次**（autoRestarts）、
 * **现在是不是被熔断/停用**（circuitOpenUntil / disabledAt）。
 * 看护的判定全在服务端，这里只渲染 —— 前端不复制任何阈值。
 */
export interface RespawnState {
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt?: number;
  nextDelayMs: number;
  circuitOpenUntil?: number;
  circuitOpenCount: number;
  firstCircuitOpenAt?: number;
  crashTimes: number[];
  /**
   * 看护是否**亲眼见过这个服务处于 running**（自本次托管记录建立以来）。
   *
   * 面板必须读它：`false` 意味着这条 failed 是**历史**（服务端重建留下的死记录），
   * 看护不会追认重启 —— 运维页显示"已纳入看护"，而实际上永远不会有人拉起它。
   * 这是最容易把"没人管"误读成"有人管"的一类，总览页据此把它列进待办。
   */
  seenRunning?: boolean;
  lastHandledExitAt?: number;
  nextAttemptAt?: number;
  disabledAt?: number;
  disabledReason?: string;
  note?: string;
}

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
  /** 崩溃看护状态（仅面板托管过的服务有；未托管时 undefined） */
  respawn?: RespawnState;
}

export interface ServiceRuntime {
  name: string;
  online: boolean;
  lastCheckedAt: number | null;
  failCount: number;
  run: RunView;
}

/** 服务出现在哪些服务组里（派生字段，由服务端现算） */
export type ServiceView = RegisteredService & ServiceRuntime & { groups: string[] };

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
  /** 基建级服务（不传时服务端按注册名自动识别） */
  critical?: boolean;
}

/**
 * 编辑请求体（PUT /api/services/:name）。
 *
 * 与 RegisterRequest 的差别只有一个：**没有 name**。注册名是注册表主键
 * （也是日志文件名与服务组的引用键），改它等于"删旧的 + 建新的"，
 * 不该藏在一次编辑里 —— 所以它固定在 URL 上，体里不出现。
 *
 * 其余字段全部可选，语义是"整项替换"：没给的字段回默认（见服务端 buildServiceEntry）。
 * 前端编辑弹窗本来就提交全量字段，所以这条规则在界面上无感。
 */
export type UpdateServiceRequest = Omit<RegisterRequest, 'name'>;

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
  /** 已配置的服务组数量 */
  groupCount: number;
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
  /** 服务端自己的 pid */
  pid: number;
  /** 面板自身启动时刻（自启宽限期基准） */
  bootedAt: number;
  /** 自启动实现方式 */
  autostartMode: AutostartMode;
  autostartDetail: string;
}

/** 自启动实现方式（与 server/src/types.ts 对齐） */
export type AutostartMode = 'container-restart-policy' | 'none';

/** 服务组（一组要一起起停的服务） */
export interface ServiceGroup {
  name: string;
  title?: string;
  description?: string;
  order: number;
  /** 成员注册名，顺序 = 启动顺序 */
  members: string[];
  /** 是否在服务端启动时自动拉起 */
  autostart: boolean;
  source: 'ai' | 'manual' | 'cli';
  createdAt: number;
  updatedAt: number;
}

export interface GroupMemberView {
  name: string;
  missing: boolean;
  online: boolean;
  runState: RunView['state'] | 'unknown';
  canStart: boolean;
  canStop: boolean;
  reason?: string;
  port?: number;
  /**
   * 该成员自己的网页地址（直连, 不经面板 /proxy/ 映射）, 由服务端下发。
   * 用户 2026-10-09 要求: 服务组里每一条服务项点了要打开它自己的网页。
   * 以前点名字只是「在列表里定位它」, 而定位需要 protocol/host/path 三个字段,
   * 组视图手上只有 port —— 所以这个地址由服务端现算下发 (server/src/groupControl.ts)。
   */
  url?: string;
  workdir?: string;
  startCommand?: string;
  respawn?: RespawnState;
}

export interface ServiceGroupView extends ServiceGroup {
  membersView: GroupMemberView[];
  total: number;
  onlineCount: number;
  runningCount: number;
  empty: boolean;
  healthy: boolean;
  canStartAll: boolean;
  canStopAll: boolean;
}

export interface GroupRequest {
  name: string;
  title?: string;
  description?: string;
  order?: number;
  members: string[];
  autostart?: boolean;
  source?: 'ai' | 'manual' | 'cli';
}

export interface GroupActionItem {
  name: string;
  ok: boolean;
  action: 'started' | 'stopped' | 'skipped' | 'failed';
  message: string;
  online?: boolean;
  readyMs?: number | null;
}

export interface GroupActionResult {
  name: string;
  ok: boolean;
  items: GroupActionItem[];
  summary: string;
}

export interface AutostartRunResult {
  at: number;
  trigger: 'boot' | 'manual';
  mode: AutostartMode;
  items: GroupActionResult[];
  skippedGroups: string[];
  deferred: boolean;
  note?: string;
}

export interface AutostartStatus {
  mode: AutostartMode;
  detail: string;
  enabled: boolean;
  last: AutostartRunResult | null;
  groups: { name: string; title?: string; autostart: boolean; members: string[] }[];
}

/* ─────────────────── 运维（事件流 / 崩溃看护 / 通知通道） ─────────────────── */

export type OpsEventLevel = 'info' | 'warn' | 'error';

/** 事件类型（与 server/src/events.ts 的 OpsEventType 对齐，直接用字符串） */
export type OpsEventType =
  | 'server.boot'
  | 'service.started'
  | 'service.start_failed'
  | 'service.stopped'
  | 'service.restarting'
  | 'service.circuit_open'
  | 'service.circuit_reset'
  | 'service.auto_disabled'
  | 'watchdog.started'
  | 'watchdog.stopped'
  | 'watchdog.enabled'
  | 'watchdog.disabled'
  | 'watchdog.error'
  | 'notify.sent'
  | 'notify.skipped'
  | 'notify.unavailable'
  | 'notify.failed'
  | 'autostart.run'
  | 'resource.cpu_high'
  | 'resource.mem_high';

export interface OpsEvent {
  id: number;
  /** 服务端盖的时间戳 —— 事件流的核心价值（日志里没有它） */
  at: number;
  level: OpsEventLevel;
  type: OpsEventType;
  service?: string;
  group?: string;
  message: string;
  detail?: Record<string, string | number | boolean | null>;
}

export interface OpsEventsResponse {
  events: OpsEvent[];
  days: string[];
  buffered: number;
  bytes: number;
}

/** 看护总览的一行（与 server/src/supervisor.ts 的 OpsWatchdogItem 对齐） */
export interface OpsWatchdogItem {
  name: string;
  managed: boolean;
  configurable: boolean;
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt: number | null;
  circuitOpenUntil: number | null;
  circuitOpenCount: number;
  crashCountInWindow: number;
  disabledAt: number | null;
  disabledReason?: string;
  note?: string;
}

export interface OpsWatchdogStats {
  watched: number;
  armed: number;
  restarting: number;
  circuitOpen: number;
  disabled: number;
  totalAutoRestarts: number;
}

export interface OpsWatchdogResponse {
  enabled: boolean;
  intervalMs: number;
  stats: OpsWatchdogStats;
  notify: { available: boolean; reason?: string; source?: string };
  items: OpsWatchdogItem[];
}

// ---- 定时提醒 (2026-10-05) ----

export interface ReminderSound {
  kind: 'system' | 'none';
  /** 宿主视角的音频文件绝对路径 */
  file?: string;
}

export interface Reminder {
  id: string;
  name: string;
  enabled: boolean;
  intervalMinutes: number;
  title: string;
  body: string;
  /** 库存图标名 或 宿主视角文件路径 */
  icon?: string;
  sound: ReminderSound;
  /** true = 通知永不自动消失，必须手动关（用户明确要求的语义） */
  sticky: boolean;
  createdAt: number;
  updatedAt: number;
  lastFiredAt: number | null;
  fireCount: number;
  /** 派生：还有多久响（面板显示倒计时） */
  nextInMs: number;
  /** 派生：配置的音效文件在宿主上确实存在 */
  soundAvailable: boolean;
}

export interface ReminderList {
  items: Reminder[];
  /** 实测在本机存在的可选音效 */
  sounds: Array<{ label: string; file: string }>;
  minIntervalMinutes: number;
}

export interface ReminderInput {
  name: string;
  enabled?: boolean;
  intervalMinutes?: number;
  title?: string;
  body?: string;
  icon?: string;
  sound?: ReminderSound;
  sticky?: boolean;
}

/**
 * 面板的顶层视图（侧栏导航项）。2026-10-05 从 PanelTabs.tsx 迁到这里 ——
 * 横向 Tab 栏已被侧栏（Shell.tsx）取代, 但**类型仍是共享契约**
 * （App 持有当前页、Shell 负责渲染导航）, 所以留在 types 里而不是随手删掉。
 */
export type PanelTab =
  | 'overview'
  | 'groups'
  | 'all'
  | 'autostart'
  | 'reminders'
  | 'resources'
  | 'ops';

// ---- 资源监控 (2026-10-27) ----
// 类型定义在 resourceTypes.ts (本文件已到 500 行上限, 且那套是数值序列而非离散结构).
// 这里转发导出, 调用方仍然只 import '../types' 一处.
export type {
  ResourceAlert,
  ResourceAlertKind,
  ResourceRow,
  ResourceServiceHistory,
  ResourceSnapshot,
  ResourceSystemPoint,
  ResourcesResponse,
} from './resourceTypes';
