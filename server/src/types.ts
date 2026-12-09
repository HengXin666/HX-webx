/**
 * HX-Webx 共享类型定义（服务端 / 前端共用，保持结构一致）
 *
 * 前端有一份独立拷贝（web/src/types.ts），改这里记得同步；
 * 这是已知的重复，换来前端不跨包引用源码。
 */
import type { DeployFields, DeployFieldsInput } from './platformTypes.js';

export * from './platformTypes.js';

/** 服务注册信息 */
export interface RegisteredService extends DeployFields {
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
  /**
   * 基建级服务（2026-10-05）。
   *
   * 语义只有一条：**除非用户手动停止，否则它必须永远在**。
   * 出口代理 / 浏览器服务这类基建，别的业务全挂在它上面 ——
   * 它不在的时候，依赖它的服务不是"降级"，是直接不可用。
   * 而普通服务崩了躺一会儿，用户可能根本没在用它。
   *
   * 所以标记了 critical 的服务：
   *   · 连崩**不会**走到"看护自动停用"那条死路，改为无限退避重试
   *     （退避有上限，见 supervisor.ts 的 CRITICAL_BACKOFF_MS）；
   *   · 冷却结束照样重试，与"崩了再拉"一样主动；
   *   · 用户手动停止仍然照停 —— 这条边界不因为它重要就放宽。
   *
   * 决策见 .agents/notes/implemented/feature/2026-10-05-critical-services-never-give-up.md
   */
  critical?: boolean;
}

/** 托管运行状态（派生状态，不是声明） */
export type RunState = 'running' | 'stopped' | 'failed' | 'degraded';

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
  /**
   * 这条记录是**服务端启动对账**时发现进程已不在的（`reconcile()` 打的标记）。
   *
   * 它必须与"看护亲眼看到它崩了"区分开，因为**事实不同**：
   *   容器/服务端重建会连带杀掉面板托管的进程（它们同属一个 cgroup），
   *   那是**服务端自己的死**，不是服务的死。实测踩过：一次 `docker compose up -d`
   *   重建镜像后，`hx-email / hx-pxy / hxcp` 三个服务被记成"异常退出"并累加崩溃计数
   *   （各 2 次，再崩一次就会误熔断），而它们的日志里根本没有退出痕迹。
   *
   * 语义：进程该恢复（用户要的就是"停了也能自己回来"），但**不该被记成崩溃** ——
   * 计数与"异常退出"的措辞都是对服务的指控，指控错了会让熔断误伤无辜服务。
   */
  bootRecoveredAt?: number;
  /**
   * 崩溃自愈看护状态（仅本进程拉起的服务有）。
   *
   * 为什么放在 `runtime.json` 而不是 `data/autostart.json`：
   * 这一份是**驱动动作的输入**（下次该不该拉、什么时候拉），后者是**给人看的报告**；
   * 而且熔断的价值就在于**跨服务端重启仍然记住**连崩次数 —— 纯内存计数做不到。
   *
   * 决策见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
   */
  respawn?: RespawnState;
}

/**
 * 看护状态（派生状态的一部分，随 `runtime.json` 落盘）。
 *
 * 崩溃判定只看**时间戳**，不看健康检查结果 —— 多一个健康门会让
 * 「崩溃 → 重启 → 立刻再崩」这条最该被熔断的路径在窗口里留下空档。
 */
export interface RespawnState {
  /** 看护开关（面板「启动」默认纳入；关掉时同时清空崩溃窗口） */
  enabled: boolean;
  /** 累计自动重启次数（跨重启保留，用于面板显示"这台机器救过它几次"） */
  autoRestarts: number;
  /** 最近一次自动重启的时刻 */
  lastRestartAt?: number;
  /** 下一次动作前要等的毫秒数（0 = 立即） */
  nextDelayMs: number;
  /** 熔断冷却结束时刻；未定义 = 当前没有熔断 */
  circuitOpenUntil?: number;
  /** 累计熔断次数（配合 firstCircuitOpenAt 判定"慢速抖动"→ 自动停用） */
  circuitOpenCount: number;
  /** 本场抖动里第一次熔断的时刻 */
  firstCircuitOpenAt?: number;
  /** 崩溃窗口内的崩溃时刻（判定熔断的唯一依据） */
  crashTimes: number[];
  /**
   * 看护是否**亲眼见过这个服务处于 running**（自本次托管记录建立以来）。
   *
   * 这是"要不要重启"的第一道闸门，也是最容易被漏掉的一条：
   * `runtime.json` 里可能躺着几周前就已退出的记录（服务端重启过、服务早就没了），
   * 那**不是崩溃，是历史**。没有这道闸门，看护进程一起来就会把这类陈年记录
   * 全部当成"刚崩了"并逐个拉起 —— 那不是自愈，是把用户有意停掉的服务擅自开机。
   * 实测本机升级时就有 7 条这样的记录（最老的 13.9 天前退出）。
   *
   * 所以判据是：**只对"我自己看着它跑过、然后它死了"的服务负责**。
   * 陈旧记录会被如实标注为"未经观测，不追认重启"，而不是被静默拉起。
   */
  seenRunning?: boolean;
  /**
   * 看护上一次**已经处理过**的那次退出的时刻（= `ManagedRun.exitAt`）。
   *
   * 存在的理由：`buildRunView` 会把死掉的 PID 就地改判为 failed，但它不知道
   * "这个失败有没有被看护处理过"。5s 的 tick 会把同一份 failed 反复送进判定，
   * 没有这道闸门，一个服务会在 3 个 tick（约 10s）内自己把自己熔断。
   */
  lastHandledExitAt?: number;
  /** 下一次允许动作的最早时刻（退避 / 熔断冷却），未到时 tick 不动它 */
  nextAttemptAt?: number;
  /** 被自动停用的时刻（非空 = 看护已放弃这个服务，等用户手动启动） */
  disabledAt?: number;
  disabledReason?: string;
  /** 人话状态，直接显示在面板上 */
  note?: string;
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
  /**
   * 崩溃看护状态（仅面板托管过的服务有）。
   *
   * 刻意放在 RunView 而不是只留在 `/api/ops/watchdog`：卡片上要能一眼看到
   * "这个服务崩了会被自动拉起来吗、现在是不是在熔断冷却中" ——
   * 让用户为了看一个徽章再点进运维页，那这个能力就会没人用。
   */
  respawn?: RespawnState;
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

/**
 * 对外展示的完整服务视图。
 *
 * `groups` 是【派生】字段：这个服务出现在哪些服务组里（由 GroupStore 现算）。
 * 它不属于 RegisteredService —— 注册项不该知道组的存在（见 routes/api.ts 的说明）。
 */
export type ServiceView = RegisteredService & ServiceRuntime & { groups: string[] };

/** 注册请求体 */
export interface RegisterRequest extends DeployFieldsInput {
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
  /**
   * 基建级服务（2026-10-05）：true = 连崩也永不放弃，改为无限退避重试。
   * 出口代理 / 浏览器服务这类别的业务挂在上面的服务才该打这个标记。
   */
  critical?: boolean;
}

/**
 * 更新请求体（PUT /api/services/:name）。
 *
 * 与 RegisterRequest 的关系：`name` 不在体内（它就是路径参数），其余字段全部可选，
 * 但**校验与归一规则完全共用同一段代码**（见 routes/api.ts 的 buildServiceEntry）。
 * 这样「注册」与「编辑」不会各自漂移出一套端口/路径/healthPath 的判据 ——
 * 本仓在"同一事实两处判据"上栽过（见 .agents/notes 里 cached()/verdict_of() 那条教训）。
 *
 * 为什么用 PUT 而不是 PATCH：注册项是一个**整体声明**，前端弹窗本来就
 * 拿全量字段提交；PATCH 会多出一条"哪些字段可局部改、缺省算不算清除"的规则，
 * 而那条规则没有任何调用方需要。语义上 PUT = "用这份声明替换掉这一项"。
 */
export type UpdateServiceRequest = Omit<RegisterRequest, 'name'>;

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

/**
 * 按端口杀死的结果（POST /api/services/:name/kill）。
 *
 * `released` 是 2026-10-05 修「杀死后无法再启动」的核心字段：
 * 它表示**托管记录是否已从"声称在跑"放开**。没有它，调用方无从判断
 * 下一次「启动」会不会被陈旧记录挡成 409「已在运行」。
 */
export interface KillByPortResult {
  ok: boolean;
  /** false = 端口上没有找到任何进程 */
  message?: string;
  name: string;
  signal: 'SIGTERM' | 'SIGKILL';
  results: KillResult[];
  /** 托管记录是否已放开（没有托管记录时为 false） */
  released: boolean;
  /** 由路由层补：是否连同注册项一起移除（仅 SIGKILL） */
  unregistered?: boolean;
  /** 由路由层补：被一并摘除的服务组名 */
  removedFromGroups?: string[];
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
  /** 已配置的服务组数量（面板头部用） */
  groupCount: number;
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
  /** 服务端自己的 pid（面板要判断"自启编排器还活着吗"） */
  pid: number;
  /** 面板自身所在容器/进程是何时启动的（epoch ms，用于自启宽限期判定） */
  bootedAt: number;
  /**
   * 自启动实现方式（见 .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md）:
   * - container-restart-policy: 容器 `restart: unless-stopped` 拉起服务端，服务端再编排服务组
   * - compose-run-once:        compose 的一次性编排容器（服务端在宿主直跑或改用 systemd 时）
   * - none:                    两样都没有，自启动不会发生（如实告知，不假装成功）
   */
  autostartMode: AutostartMode;
  /** 人话说明 */
  autostartDetail: string;
}

/**
 * 服务端为「自启动」做了什么（探测结果，不是配置）。
 *
 * - `container-restart-policy`: 容器 `restart: unless-stopped` 拉起服务端，
 *   服务端启动后再编排服务组（真正需要写代码的只有后半段）。
 * - `none`: 服务端在宿主直跑，没有可用的拉起机制 —— 如实告知，不假装成功。
 */
export type AutostartMode = 'container-restart-policy' | 'none';

/**
 * 服务组 —— 一组要一起起停的服务（典型：某个项目的「后端 + 前端」）。
 *
 * 这是【声明】（落盘 data/groups.json），与 registry.json / runtime.json 同一套分层：
 * 组不持有进程，进程仍然记在 runtime.json 的【单个服务】名下 —— 组只是一个
 * "批量动作的作用域"，所以它永远不可能和运行态失配。
 *
 * 决策见 .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md
 */
export interface ServiceGroup {
  /** 组名（唯一，与注册名同一套字符规范） */
  name: string;
  /** 展示标题（留空就用 name） */
  title?: string;
  /** 这个组是干什么的 */
  description?: string;
  /** 成组显示时的排序权重，小的在前 */
  order: number;
  /** 成员服务注册名（顺序 = 启动顺序） */
  members: string[];
  /**
   * 是否在服务端启动时自动拉起整组（组内按顺序启动、每个都等端口就绪）。
   * 注意：真正让"开机自启"成立的是容器/服务端的自启（restart policy），
   * 这个字段只决定"被拉起之后要不要顺带把这一组服务也带起来"。
   */
  autostart: boolean;
  source: 'ai' | 'manual' | 'cli';
  createdAt: number;
  updatedAt: number;
}

/** 注册 / 更新服务组的请求体（POST /api/groups） */
export interface GroupRequest {
  name: string;
  title?: string;
  description?: string;
  order?: number;
  members?: string[];
  autostart?: boolean;
  source?: 'ai' | 'manual' | 'cli';
}

/** 组内单个服务的实时概览（卡片渲染用，不再单独发请求） */
export interface GroupMemberView {
  name: string;
  /** 注册项已不存在（组里留着一个坏名字） */
  missing: boolean;
  online: boolean;
  runState: RunView['state'] | 'unknown';
  canStart: boolean;
  canStop: boolean;
  /** 不能启停的原因（取服务的 startBlockedReason / stopBlockedReason） */
  reason?: string;
  port?: number;
  /**
   * 该成员「自己的」网页地址（直连，不经面板 /proxy/ 映射）。
   * 由服务端现算下发，而不是让前端拼：拼接要用到 protocol/host/path 三个注册字段，
   * 而这些字段此前并不下发到组视图 —— 前端手上只有 port，拼不出来，
   * 只能为了开个网页再拉一次完整服务列表。
   * 同一判据的前端说明见 web/src/directUrl.ts。
   */
  url?: string;
  workdir?: string;
  startCommand?: string;
  /** 崩溃看护状态（组卡片上要能看出"这一组的成员崩了会不会被拉起来"） */
  respawn?: RespawnState;
}

/** 组的对外视图（GET /api/groups） */
export interface ServiceGroupView extends ServiceGroup {
  membersView: GroupMemberView[];
  /** 组内【已注册】成员数（missing=false 的个数） */
  total: number;
  /** 组内在线数 */
  onlineCount: number;
  /** 组内由面板托管且正在跑的个数 */
  runningCount: number;
  /** 成员全空 → 空组（没配成员，或成员都被注销了） */
  empty: boolean;
  /** 整组是否算"跑起来了"：至少一个成员在跑，且没有成员处于 failed */
  healthy: boolean;
  /** 可一键启动的依据：至少有一个成员现在能启动 */
  canStartAll: boolean;
  /** 可一键停止的依据：至少有一个成员可由面板停止 */
  canStopAll: boolean;
}

/** 一次批量启停里，单个成员的结果 */
export interface GroupActionItem {
  name: string;
  ok: boolean;
  /** 该成员走到哪一步：skipped(无需动作) / started / stopped / failed */
  action: 'started' | 'stopped' | 'skipped' | 'failed';
  message: string;
  /** 启动后端口是否就绪 */
  online?: boolean;
  readyMs?: number | null;
}

export interface GroupActionResult {
  name: string;
  /** 整组是否全部成功（skipped 不算失败） */
  ok: boolean;
  items: GroupActionItem[];
  /** 一句话汇总，直接给 toast 用 */
  summary: string;
}

/** 自启动编排的一次运行结果（落盘 data/autostart.json，面板只读展示） */
export interface AutostartRunResult {
  /** 这一次编排是什么时候跑的（服务端启动时刻） */
  at: number;
  /** 触发来源：服务端进程启动 / 手动 POST /api/autostart/run */
  trigger: 'boot' | 'manual';
  mode: AutostartMode;
  items: GroupActionResult[];
  /** 有没有组因为 autostart=false 被跳过 */
  skippedGroups: string[];
  /** 还在宽限期内、这一轮故意没动（服务端刚启动） */
  deferred: boolean;
  note?: string;
}
