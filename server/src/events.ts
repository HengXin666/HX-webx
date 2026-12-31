/**
 * 运维事件流 —— 「编排层自己看到的发生了什么」。
 *
 * 与 `data/logs/<name>.log` 的分工（两者**刻意互不复制**）：
 *   · 日志   = 服务子进程的 stdout/stderr，可能几十 MB，**没有服务端的时间戳**，
 *              崩溃那一刻的最后一行常常连自己是什么时候写的都不知道；
 *   · 事件   = 编排层的动作（启动/停止/崩溃/重启/熔断/停用/通知结果），
 *              一行一条 JSONL，**每条都有服务端盖的 `at`**。
 *
 * 所以"这个服务是什么时候没的"只有事件流回答得了 —— 这不是重复记录，是两种事实。
 *
 * 落盘格式选 JSONL（`data/ops/events-YYYY-MM-DD.jsonl`，按天切分，追加写）而不是
 * 一个 JSON 数组：数组每次都要整份读改写，崩溃正好发生在写的中途就会丢整天的记录；
 * 追加写天然原子到行级别，坏了一行也只坏一行。
 *
 * **不做 SSE**：面板已有 3s 轮询，运维事件的实时性要求是秒级而不是毫秒级，
 * 多加一条长连接就要多一套断线重连与鉴权面。
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
 */
import type { LauncherEventType } from './apps/types.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { redactMessage } from './redact.js';

/**
 * 事件类型：编排层的动作全集。前端按前缀分组展示，别随意改名。
 *
 * 刻意**没有** `service.crashed` 与 `service.circuit_reset`：
 *   · "崩了"由 `service.restarting` / `service.circuit_open` 承载 —— 一个崩溃事件
 *     如果没有后续动作，它就只是一条没有人会去读的噪声；
 *   · 冷却结束的"重试"是 `service.restarting` 的一次，事件流里缺的是**结果**，
 *     而结果由这次重启是 `service.started` 还是又一条 `service.circuit_open` 给出。
 * 声明了却没人写的类型等于一张永远空着的表 —— 前端的筛选下拉里会多出永不命中的选项。
 */
export type OpsEventType =
  | LauncherEventType
  | 'server.boot'
  | 'service.started'
  | 'service.start_failed'
  | 'service.stopped'
  | 'service.killed'
  | 'service.restarting'
  | 'service.circuit_open'
  | 'service.circuit_reset'
  | 'service.auto_disabled'
  // A crashed hx-app-svc-* unit restarted by systemd, and systemd giving up at its start limit
  | 'service.systemd_restarted'
  | 'service.systemd_gave_up'
  // A managed process left in the panel's cgroup is killed with the panel container
  | 'service.cgroup_trapped'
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
  | 'boot.started'
  | 'boot.finished'
  // ---- 统一认证 (2026-10-05) ----
  // 登录成功/失败必须进事件流: 面板绑在 *:36000 (非仅回环), 爆破尝试要留痕,
  // 否则"谁在什么时候试过登进来"无从查证 —— 这是认证中心的基本审计面。
  | 'auth.login'
  | 'auth.login_failed'
  // ---- 定时提醒 (2026-10-05) ----
  // 提醒是"该响的时候必须响"的东西, 所以既要记**触发**(证明它响过),
  // 也要记**用户何时关掉**(证明它是被动关的还是自己消失的)。
  // 少了后者, "提醒没生效"与"我关太快没看见"就分不清。
  | 'reminder.created'
  | 'reminder.updated'
  | 'reminder.deleted'
  | 'reminder.fired'
  // ---- 资源监控 (2026-10-27) ----
  // 超阈值必须进事件流, 否则"什么时候开始吃满内存"只能靠人正好打开资源页才看得到,
  // 而定时监督的价值恰恰在于人不在的时候也留痕.
  | 'resource.cpu_high'
  | 'resource.mem_high'
  // One redeploy: started, one line per step, finished with the outcome
  | 'deploy.started'
  | 'deploy.step'
  | 'deploy.finished'
  // A state file migrated at boot, or kept read-only because it is newer or unreadable
  | 'state.migrated'
  | 'state.read_only';

export type OpsEventLevel = 'info' | 'warn' | 'error';

/** `detail` 只允许标量 —— 它会被原样写进 JSONL 并在前端表格里渲染 */
export type OpsDetailValue = string | number | boolean | null;

const redactDetail = (d: Record<string, OpsDetailValue>): Record<string, OpsDetailValue> =>
  Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' ? redactMessage(v) : v]));

export interface OpsEvent {
  /** 进程内自增序号（重启后从 1 开始；跨进程唯一性靠 at + service） */
  id: number;
  /** 服务端盖的时间戳（epoch ms）—— 事件流的核心价值就在这个字段 */
  at: number;
  level: OpsEventLevel;
  type: OpsEventType;
  /** 关联的服务注册名（编排类事件才有） */
  service?: string;
  /** 关联的服务组名 */
  group?: string;
  /** 一行人话，直接给面板/通知用 */
  message: string;
  detail?: Record<string, OpsDetailValue>;
}

/** 内存里保留的最近事件条数（列表接口用；磁盘上留全量） */
export const OPS_RING_MAX = 500;

/** 单次列表接口最多返回多少条 */
export const OPS_LIST_MAX = 500;

export interface OpsQuery {
  limit?: number;
  level?: OpsEventLevel;
  service?: string;
  /** 只要这个时刻之后的事件（epoch ms） */
  since?: number;
}

function dayStamp(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export class EventStore {
  private ring: OpsEvent[] = [];
  private nextId = 1;
  /** 落盘失败只吵一次：事件流本身不该因为磁盘问题把日志刷爆 */
  private warned = false;
  private listeners: Array<(event: OpsEvent) => void> = [];

  constructor(private dataDir: string) {
    mkdirSync(this.dirPath, { recursive: true });
  }

  /** 事件目录（JSONL 按天切分） */
  get dirPath(): string {
    return join(this.dataDir, 'ops');
  }

  /** 某一天的事件文件路径；不传就是今天 */
  fileFor(at = Date.now()): string {
    return join(this.dirPath, `events-${dayStamp(at)}.jsonl`);
  }

  /**
   * 追加一条事件。**同步写**：崩溃/熔断这类事件必须在下一次 tick 或进程退出之前
   * 就落到盘上，异步写在这里只会制造"事件丢了但服务确实崩过"的困惑。
   */
  append(input: Omit<OpsEvent, 'id' | 'at'> & { at?: number }): OpsEvent {
    const at = input.at ?? Date.now();
    const event: OpsEvent = {
      id: this.nextId++,
      at,
      level: input.level,
      type: input.type,
      message: redactMessage(input.message),
      ...(input.service ? { service: input.service } : {}),
      ...(input.group ? { group: input.group } : {}),
      ...(input.detail ? { detail: redactDetail(input.detail) } : {}),
    };
    this.ring.push(event);
    if (this.ring.length > OPS_RING_MAX) this.ring.splice(0, this.ring.length - OPS_RING_MAX);
    this.persist(event);
    for (const listener of this.listeners) listener(event);
    return event;
  }

  /** Called after every append; listeners must not throw */
  subscribe(listener: (event: OpsEvent) => void): void {
    this.listeners.push(listener);
  }

  /** Delete day files older than retentionDays; returns the removed days */
  prune(retentionDays: number, now = Date.now()): string[] {
    const cutoff = dayStamp(now - retentionDays * 86_400_000);
    const removed: string[] = [];
    for (const day of this.days()) {
      if (day >= cutoff) continue;
      try {
        unlinkSync(join(this.dirPath, `events-${day}.jsonl`));
        removed.push(day);
      } catch {
        /* next sweep retries */
      }
    }
    return removed;
  }

  private persist(event: OpsEvent): void {
    try {
      appendFileSync(this.fileFor(event.at), `${JSON.stringify(event)}\n`, 'utf-8');
    } catch (err) {
      if (!this.warned) {
        this.warned = true;
        console.error('[ops] 事件落盘失败（后续同类失败不再重复报告）:', (err as Error).message);
      }
    }
  }

  /** 内存里的最近事件（新的在后），按条件过滤 */
  list(query: OpsQuery = {}): OpsEvent[] {
    const limit = Math.min(Math.max(query.limit ?? 200, 1), OPS_LIST_MAX);
    let out = this.ring;
    if (query.level) out = out.filter((e) => e.level === query.level);
    if (query.service) out = out.filter((e) => e.service === query.service);
    if (query.since) out = out.filter((e) => e.at >= query.since!);
    return out.slice(-limit);
  }

  /** 从磁盘读某一天的事件（服务端重启的事件也读得到），坏行跳过 */
  readDay(at = Date.now(), limit = OPS_LIST_MAX): OpsEvent[] {
    const file = this.fileFor(at);
    if (!existsSync(file)) return [];
    try {
      const lines = readFileSync(file, 'utf-8').split('\n').filter(Boolean);
      const events: OpsEvent[] = [];
      for (const line of lines.slice(-limit)) {
        try {
          events.push(JSON.parse(line) as OpsEvent);
        } catch {
          /* 半行/坏行跳过，不因一行坏掉整天的记录 */
        }
      }
      return events;
    } catch {
      return [];
    }
  }

  /** 有哪些天的事件文件（新的在前），供面板按日期翻 */
  days(): string[] {
    try {
      return readdirSync(this.dirPath)
        .filter((f) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
        .map((f) => f.replace(/^events-|\.jsonl$/g, ''))
        .sort()
        .reverse();
    } catch {
      return [];
    }
  }

  /** 事件文件占用的字节数（面板显示"事件日志多大"） */
  bytes(): number {
    let total = 0;
    for (const day of this.days()) {
      try {
        const file = join(this.dirPath, `events-${day}.jsonl`);
        total += statSync(file).size;
      } catch {
        /* 读不到就不计 */
      }
    }
    return total;
  }
}

