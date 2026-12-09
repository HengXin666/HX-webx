/**
 * 桌面通知通道 —— 「服务崩了要吵醒人」这件事的唯一出口。
 *
 * ## 为什么不能直接用 process.env
 *
 * 服务端由面板以 `nsenter ... setpriv --reuid=1000 ... env HOME=... PATH=...` 拉起,
 * 环境里**只有 HOME 与 PATH** —— 没有 DISPLAY / DBUS / XDG。而实测 (2026-10-04, 本机 KDE/Wayland):
 *
 * ```text
 *   /proc/1/environ            只有 TERM/COLUMNS/LINES        <- 读它什么都拿不到
 *   /proc/<桌面进程>/environ    DBUS_SESSION_BUS_ADDRESS / XDG_RUNTIME_DIR / XAUTHORITY ...
 * ```
 *
 * 所以桌面环境必须**从桌面会话进程的 environ 反推**。
 * 四条实测细节决定了实现:
 *
 * 1. `XAUTHORITY` 是每会话随机的 (`xauth_KkmDVI`), 写死必然失效 → 每次探测现读。
 * 2. `notify-send` 查**宿主根** (`/proc/1/root/usr/bin/notify-send`): nsenter 先切 mount
 *    namespace 再解析命令, 与 launcher 查 `setpriv` 同一条规矩。
 * 3. **`LANG` 必须显式注入 `C.UTF-8`**。宿主只装了 `C.utf8`, 不注入时 notify-send 以
 *    `Invalid byte sequence in conversion input` 退出 1 —— 中文通知一律发不出去,
 *    而现象看起来像"通知功能坏了"。实测: C.UTF-8 → exit 0; en_US/zh_CN.UTF-8 → exit 1。
 * 4. KDE 对秒级重复同类通知回
 *    `org.freedesktop.Notifications.Error.ExcessNotificationGeneration` 并拒收,
 *    所以**去重与限流是硬约束, 不是优化**。
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-10-04-ops-event-log-notify-supervisor.md
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { buildNsenterArgs, hostPath, type HostContext } from './launcher.js';

export type NotifyUrgency = 'low' | 'normal' | 'critical';

export interface NotifyRequest {
  title: string;
  body: string;
  urgency?: NotifyUrgency;
  /** 同一 tag 在去重窗口内只发一条（KDE 会拒掉重复通知） */
  tag?: string;
  /**
   * 图标：库存图标名（如 `dialog-warning`）或**宿主视角**的文件绝对路径。
   *
   * 路径必须是宿主视角的（`/home/hx/...`），不是容器视角
   * （`/proc/1/root/home/hx/...`）—— notify-send 经 nsenter 跑在宿主 mount
   * namespace 里，前缀会解析不到。与 notifySend() 里 hostPath/execPath 的分工同源。
   */
  icon?: string;
  /**
   * 通知自身的过期时间（ms）。**`0` = 永不自动消失**（"必须手动关闭"就靠它）。
   *
   * 与 `waitTimeoutMs` 是两件事，别混：
   *   - 本字段是**通知气泡**在屏幕上的存活时间（交给 daemon）；
   *   - `waitTimeoutMs` 是**我们等子进程**的上限（本进程自己的保护）。
   * 另外实测 KDE 只有 `critical` 才真正忽略超时；`normal` 下 `-t 0` 仍可能被收走。
   */
  expireMs?: number;
  /** 动作按钮。给了它 notify-send 会自动 `-w`（等待用户点选） */
  actions?: Array<{ name: string; label: string }>;
  /** 一直等到通知被关闭为止；`-w` 让"用户什么时候关的"变成可观测事实 */
  wait?: boolean;
  /** `wait` 模式的等待上限，默认 24h —— 防止进程无限堆积 */
  waitTimeoutMs?: number;
  /** 额外 hint（如 `string:sound-file:/path/x.oga` 让通知自带音效） */
  hints?: Array<{ type: string; name: string; value: string }>;
}

export interface NotifyResult {
  ok: boolean;
  /** 没发出去的原因（会原样写进事件流，不吞） */
  reason?: string;
  /** 命中去重窗口，主动放弃（不是失败） */
  deduped?: boolean;
  /** Dropped by the per-minute cap; the hub counts these into a digest line */
  rateLimited?: boolean;
  /** 用户点选的 action 名（仅 `actions` 模式下有值） */
  selectedAction?: string;
  /** 通知被关闭的方式：`action`（点了按钮）/ `closed`（被关掉）/ `timeout` */
  closed?: 'action' | 'closed' | 'timeout';
}

/** 同一 tag 在这个窗口内只发一条 —— 实测 KDE 会用 ExcessNotificationGeneration 拒收更快的重复 */
export const NOTIFY_DEDUPE_MS = 60_000;
/** 全局每分钟上限；超出记 skipped 事件（诚实记账，不假装发过） */
export const NOTIFY_MAX_PER_MINUTE = 6;
/** notify-send 的执行超时 */
const SEND_TIMEOUT_MS = 5_000;
/** 桌面环境探测结果的缓存时长（会话重启/换 DISPLAY 时能自愈） */
const PROBE_TTL_MS = 30_000;

/** 从桌面会话进程反推出的环境 */
export interface DesktopSession {
  /** 要注入给 notify-send 的变量（已剔除无关项） */
  env: Record<string, string>;
  /** 探测来源进程的 pid + 命令名（写进事件里便于排查） */
  source: string;
  /** notify-send 在本进程视角下的可执行路径 */
  notifySend: string;
}

const ENV_KEEP = [
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
] as const;

/** 单引号安全包裹（命令里带引号也不能被穿透） */
function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function parseEnviron(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of raw.split('\0')) {
    const eq = kv.indexOf('=');
    if (eq <= 0) continue;
    out[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  return out;
}

/**
 * 扫 `/proc/*` 找一个属于宿主用户的桌面会话进程, 把它的图形环境抄出来。
 *
 * 为什么要求 `DBUS_SESSION_BUS_ADDRESS` 而不是只看 DISPLAY: 前者是**会话总线**,
 * 通知服务 (org.freedesktop.Notifications) 挂在它上面; 只有 DISPLAY 的进程
 * (比如 Xvfb 里的 headless 浏览器) 抄过来也发不出通知。
 *
 * `busSocketOk` 的存在性校验**必须走 `hostRoot`**（容器形态是 `/proc/1/root`）。
 *   `DBUS_SESSION_BUS_ADDRESS` 里的路径是**宿主视角**（`unix:path=/run/user/1000/bus`），
 *   而容器里那个 `/run/user/1000` 根本不存在（实测：容器内 `No such file or directory`，
 *   宿主视角 `/proc/1/root/run/user/1000/bus` 才是那个 socket）。
 *   这是 launcher.ts 里那条规矩的同一个坑：**同一个进程里并存宿主路径与容器路径**，
 *   只是它在 `workdir` 上被记住了、在这里被我漏掉了。
 */
export function scanDesktopSession(
  uid: number,
  busSocketOk: (hostPath: string) => boolean = () => true,
): Omit<DesktopSession, 'notifySend'> | null {
  let pids: string[];
  try {
    pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n));
  } catch {
    return null;
  }
  for (const pid of pids) {
    const proc = `/proc/${pid}`;
    try {
      if (statSync(proc).uid !== uid) continue;
      const environ = parseEnviron(readFileSync(`${proc}/environ`, 'utf-8'));
      const bus = environ.DBUS_SESSION_BUS_ADDRESS;
      if (!bus) continue;
      // 总线 socket 必须真的在（进程可能已经死了，environ 还留着）。
      // 注意把宿主路径交给调用方去判 —— 本函数只负责抽出字符串。
      if (bus.startsWith('unix:path=')) {
        const socket = bus.replace(/^unix:path=/, '');
        if (!busSocketOk(socket)) continue;
      }
      const env: Record<string, string> = { LANG: 'C.UTF-8' };
      for (const key of ENV_KEEP) {
        const v = environ[key];
        if (v) env[key] = v;
      }
      let cmd = pid;
      try {
        cmd = `${pid} (${readFileSync(`${proc}/comm`, 'utf-8').trim()})`;
      } catch {
        /* comm 读不到就用 pid */
      }
      return { env, source: cmd };
    } catch {
      // 进程正好退出 / 权限不足：跳过，继续找下一个
    }
  }
  return null;
}

export interface NotifierOptions {
  host: HostContext;
}

/**
 * 桌面通知发送器。
 *
 * 每次 `send` 都是「探测（带缓存）→ 去重 → 调 notify-send」三步。
 *
 * 两条硬约定:
 *  1. **永不抛异常**。看护重启服务这件事比通知重要, 不能因为桌面没了就中断自愈;
 *     发不出去的结果在返回值里如实说明。
 *  2. **结果只由调用方落盘**。这个模块**不写事件流** —— 早先版本还在 Notifier 里
 *     挂了个 onResult 回调去补记失败, 结果与 watchdog 的记账合成两条事件
 *     (同一件事在事件流里出现两遍, 而且两条的措辞还不一样)。
 *     "同一事实只有一个记账处" 这条规矩在这里同样适用。
 */
export class Notifier {
  private cached: { at: number; session: DesktopSession | null; reason?: string } | null = null;
  private lastSent = new Map<string, number>();
  private recent: number[] = [];

  constructor(private opts: NotifierOptions) {}

  /** 通知通道能不能用（面板显示用） */
  availability(): { available: boolean; reason?: string; source?: string } {
    const probe = this.probe();
    return probe.session
      ? { available: true, source: probe.session.source }
      : { available: false, reason: probe.reason };
  }

  /**
   * 暴露探测到的**桌面会话环境变量**，供别的模块在宿主上执行命令时复用。
   *
   * 为什么必须走这里而不是各自去扫 /proc: 桌面环境变量（`XDG_RUNTIME_DIR`、
   * `DBUS_SESSION_BUS_ADDRESS`、`WAYLAND_DISPLAY`、`XAUTHORITY`）**不是可选的装饰**——
   * 少了 `XDG_RUNTIME_DIR`, `paplay` 会 `Connection refused`（实测退出码 1），
   * 因为 PulseAudio 的 socket 地址就在那里。而探测逻辑（扫 /proc 找桌面进程、
   * 校验总线 socket 真的存在、`XAUTHORITY` 每会话随机所以必须现读）在 `probe()` 里
   * 已经完整实现且带缓存。
   *
   * 实测踩过（2026-10-05）: 提醒引擎自己拼 nsenter 命令去播音频, 只传了 HOME,
   * 于是**声音一次都没响过** —— 而通知气泡一切正常, 所以看起来"功能是好的"。
   * 这类"两个调用方各自实现同一件事, 一个对了一个漏了"是最容易漏的缺陷形态。
   */
  desktopEnv(): Record<string, string> | null {
    return this.probe().session?.env ?? null;
  }

  /**
   * notify-send 在哪、以及该用哪个路径执行它。
   *
   * 这两个答案**不是一个路径**，分开是必须的：
   *   · **存在性判断**查宿主根（`/proc/1/root/usr/bin/notify-send`）——
   *     容器里没有 notify-send，nsenter 切进宿主 mount namespace 之后才解析得到；
   *   · **执行时传的路径**必须是宿主视角的 `/usr/bin/notify-send` ——
   *     因为在容器里**直接执行** `/proc/1/root/usr/bin/notify-send` 会 `权限不够`
   *     （实测 exit 126：容器进程无权穿越宿主根去执行宿主二进制），
   *     而 nsenter 之后 `/proc/1/root` 这个前缀本身也不该再出现。
   */
  private notifySend(): { hostPath: string; execPath: string } | null {
    for (const p of ['/usr/bin/notify-send', '/bin/notify-send']) {
      const probe = this.opts.host.hostRoot ? `${this.opts.host.hostRoot}${p}` : p;
      if (existsSync(probe)) return { hostPath: probe, execPath: p };
    }
    return null;
  }

  private probe(): { session: DesktopSession | null; reason?: string } {
    const now = Date.now();
    if (this.cached && now - this.cached.at < PROBE_TTL_MS) {
      return { session: this.cached.session, reason: this.cached.reason };
    }
    const settle = (session: DesktopSession | null, reason?: string) => {
      this.cached = { at: now, session, reason };
      return { session, reason };
    };

    if (this.opts.host.mode === 'unavailable') {
      return settle(null, `宿主执行通道不可用：${this.opts.host.reason ?? '未知'}`);
    }
    const found = this.notifySend();
    if (!found) {
      return settle(null, '宿主上没有 notify-send（需 libnotify-bin / libnotify-tools）');
    }
    // 宿主视角的 socket 路径 -> 本进程可访问路径（容器形态套 hostRoot 前缀）
    const scanned = scanDesktopSession(
      this.opts.host.uid,
      (hostSocketPath) => existsSync(hostPath(this.opts.host, hostSocketPath)),
    );
    if (!scanned) {
      return settle(
        null,
        `没有找到 uid=${this.opts.host.uid} 的桌面会话进程（无图形登录 / 会话总线未就绪）`,
      );
    }
    return settle({ ...scanned, notifySend: found.execPath });
  }

  /**
   * 发一条通知。**永远 resolve** —— 失败在返回值里说明，不抛异常（见类注释第 1 条）。
   *
   * ## 去重与限流在"必须手动关闭"场景下的例外
   *
   * 去重窗口与每分钟上限是为**看护类**通知设计的（KDE 会因过密拒收）。但定时提醒
   * 天然是"隔 40 分钟一次"，永远不会撞上这两个窗口 —— 所以这里**不需要**为提醒放宽判据，
   * 直接用同一套即可。反过来说，如果哪天有人想让提醒"每 10 秒催一次"，
   * 那会被这里挡掉：那是刻意的，10 秒一条会先把通知守护进程惹毛（并让你养成无视它的习惯）。
   */
  async send(req: NotifyRequest): Promise<NotifyResult> {
    const probe = this.probe();
    const session = probe.session;
    if (!session) {
      return { ok: false, reason: probe.reason ?? '通知通道不可用' };
    }

    // 去重：KDE 会拒掉重复通知，与其让它拒收不如我们主动放弃并如实记账。
    //
    // 去重与限流**都只对"可重复的嘈杂通知"生效**（看护重启、事件播报），
    // 对**用户亲手配置的提醒**要整体绕开 —— 见 NEEDS_ACTION_* 两条注释。
    const needsAction = (req.actions?.length ?? 0) > 0 || req.wait === true;
    const tag = req.tag ?? `${req.urgency ?? 'normal'}:${req.title}`;
    if (!needsAction) {
      const last = this.lastSent.get(tag);
      if (last !== undefined && Date.now() - last < NOTIFY_DEDUPE_MS) {
        return { ok: false, deduped: true, reason: `${NOTIFY_DEDUPE_MS / 1000}s 内已发过同类通知，主动放弃` };
      }
    }
    this.recent = this.recent.filter((t) => Date.now() - t < 60_000);
    // NEEDS_ACTION 绕过每分钟上限。
    //
    // 实测踩过**两次**（2026-10-05）: 容器一重建, 看护会同时拉起 8 个服务并各发一条
    // "服务已恢复", 瞬间打满 6 条配额 —— 于是**用户刚点下「立即提醒」的那条关键提醒
    // 被静默丢弃**, 事件流里记的是"已达上限, 本条被丢弃"。
    //
    // 这个判据错误在于把两类完全不同的通知混在一个配额里:
    //   · 看护通知是**可合并的、可丢的**（丢一条"某服务恢复了"没有损失, 下一轮还会来）;
    //   · 带按钮的提醒是**不可丢的** —— 用户配它就是为了"该响时必须响",
    //     而且它频率极低（人家是隔 40 分钟一条），根本造不成刷屏。
    // 所以绕过是有边界的: 只对**必须人工响应**的通知绕, 不是把限流整个关掉。
    // 频率失控的风险由"提醒间隔下限 1 分钟"单独兜住（见 reminders.ts）。
    if (!needsAction && this.recent.length >= NOTIFY_MAX_PER_MINUTE) {
      return { ok: false, rateLimited: true, reason: `已达到每分钟 ${NOTIFY_MAX_PER_MINUTE} 条上限，本条被丢弃` };
    }

    const urgency = req.urgency ?? 'normal';
    const argv = ['-u', urgency, '-a', 'HX-WebX', '-i', req.icon ?? iconFor(urgency)];
    if (req.expireMs !== undefined) argv.push('-t', String(req.expireMs));
    for (const h of req.hints ?? []) argv.push('-h', `${h.type}:${h.name}:${h.value}`);
    for (const a of req.actions ?? []) argv.push('-A', `${a.name}=${a.label}`);
    // 有 actions 时 notify-send 会自动 -w；显式要求等待时也加上。
    // 两者都指向同一件事：把子进程留着，直到用户关了它（或点了按钮）。
    if (req.wait || (req.actions?.length ?? 0) > 0) argv.push('-w');
    argv.push(req.title, req.body);

    const result = await this.spawnNotify(session, argv, req.waitTimeoutMs);
    if (result.ok) {
      this.lastSent.set(tag, Date.now());
      this.recent.push(Date.now());
    }
    return result;
  }

  private spawnNotify(
    session: DesktopSession,
    argv: string[],
    waitTimeoutMs?: number,
  ): Promise<NotifyResult> {
    const host = this.opts.host;
    // 环境变量必须在命令之前赋值（bash -lc 里 `VAR=x cmd` 的形式）
    const envPrefix = Object.entries(session.env)
      .map(([k, v]) => `${k}=${shq(v)}`)
      .join(' ');
    // 带 -A 时 notify-send 会把选中的 action 名打到 **stdout**，所以那种情况要收 stdout。
    const wantsStdout = argv.includes('-A') || argv.includes('-w');
    const cmdline = `${envPrefix} ${shq(session.notifySend)} ${argv.map(shq).join(' ')}`;

    let file: string;
    let args: string[];
    let env: NodeJS.ProcessEnv;
    if (host.mode === 'container-nsenter') {
      file = '/usr/bin/nsenter';
      args = buildNsenterArgs(host, host.home, cmdline);
      env = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
    } else {
      file = '/bin/bash';
      args = ['-lc', cmdline];
      env = { ...process.env };
    }

    // 等待模式下超时上限完全不同：默认 24h（"必须手动关闭"意味着可能过夜没人管），
    // 而不是 5s —— 后者会在用户还没看到时就把通知连同子进程一起收掉。
    const timeoutMs = waitTimeoutMs ?? (wantsStdout ? 24 * 3600_000 : SEND_TIMEOUT_MS);

    return new Promise<NotifyResult>((resolve) => {
      let settled = false;
      const finish = (r: NotifyResult) => {
        if (!settled) {
          settled = true;
          resolve(r);
        }
      };
      let child;
      try {
        child = spawn(file, args, {
          stdio: ['ignore', wantsStdout ? 'pipe' : 'ignore', 'pipe'],
          env,
        });
      } catch (err) {
        return finish({ ok: false, reason: `无法执行 notify-send: ${(err as Error).message}` });
      }
      let stderr = '';
      let stdout = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf-8');
      });
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* 已退出 */
        }
        // 等待模式超时 ≠ 失败: 通知确实发出去过, 只是没人关它。
        // 如实记成 ok + timeout, 这样事件流里"从来没提醒过"与"提醒了但没人理"能区分开。
        if (wantsStdout) return finish({ ok: true, closed: 'timeout' });
        finish({ ok: false, reason: `notify-send 超时（${timeoutMs}ms）未返回` });
      }, timeoutMs);
      child.on('error', (err) => {
        clearTimeout(timer);
        finish({ ok: false, reason: `无法执行 notify-send: ${err.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          const action = stdout.trim().split('\n').filter(Boolean).pop();
          // `-w` 下: 有 action 输出 = 用户点了按钮; 无输出 = 通知被关掉(或超时前消失)
          return finish(
            action
              ? { ok: true, selectedAction: action, closed: 'action' }
              : wantsStdout
                ? { ok: true, closed: 'closed' }
                : { ok: true },
          );
        }
        const msg = stderr.trim().split('\n').slice(-2).join(' | ');
        finish({ ok: false, reason: `notify-send 退出码 ${code}${msg ? `: ${msg}` : ''}` });
      });
    });
  }
}

function iconFor(urgency: NotifyUrgency): string {
  if (urgency === 'critical') return 'dialog-error';
  if (urgency === 'low') return 'dialog-information';
  return 'dialog-warning';
}

