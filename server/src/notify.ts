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
}

export interface NotifyResult {
  ok: boolean;
  /** 没发出去的原因（会原样写进事件流，不吞） */
  reason?: string;
  /** 命中去重窗口，主动放弃（不是失败） */
  deduped?: boolean;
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
 * ★ `busSocketOk` 的存在性校验**必须走 `hostRoot`**（容器形态是 `/proc/1/root`）。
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
   * notify-send 在哪、以及该用哪个路径执行它。
   *
   * ★ 这两个答案**不是一个路径**，分开是必须的：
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
   */
  async send(req: NotifyRequest): Promise<NotifyResult> {
    const probe = this.probe();
    const session = probe.session;
    if (!session) {
      return { ok: false, reason: probe.reason ?? '通知通道不可用' };
    }

    // 去重：KDE 会拒掉重复通知，与其让它拒收不如我们主动放弃并如实记账
    const tag = req.tag ?? `${req.urgency ?? 'normal'}:${req.title}`;
    const last = this.lastSent.get(tag);
    if (last !== undefined && Date.now() - last < NOTIFY_DEDUPE_MS) {
      return { ok: false, deduped: true, reason: `${NOTIFY_DEDUPE_MS / 1000}s 内已发过同类通知，主动放弃` };
    }
    this.recent = this.recent.filter((t) => Date.now() - t < 60_000);
    if (this.recent.length >= NOTIFY_MAX_PER_MINUTE) {
      return { ok: false, reason: `已达到每分钟 ${NOTIFY_MAX_PER_MINUTE} 条上限，本条被丢弃` };
    }

    const urgency = req.urgency ?? 'normal';
    const argv = ['-u', urgency, '-a', 'HX-WebX', '-i', iconFor(urgency), req.title, req.body];
    const result = await this.spawnNotify(session, argv);
    if (result.ok) {
      this.lastSent.set(tag, Date.now());
      this.recent.push(Date.now());
    }
    return result;
  }

  private spawnNotify(session: DesktopSession, argv: string[]): Promise<NotifyResult> {
    const host = this.opts.host;
    // 环境变量必须在命令之前赋值（bash -lc 里 `VAR=x cmd` 的形式）
    const envPrefix = Object.entries(session.env)
      .map(([k, v]) => `${k}=${shq(v)}`)
      .join(' ');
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
        child = spawn(file, args, { stdio: ['ignore', 'ignore', 'pipe'], env });
      } catch (err) {
        return finish({ ok: false, reason: `无法执行 notify-send: ${(err as Error).message}` });
      }
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf-8');
      });
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* 已退出 */
        }
        finish({ ok: false, reason: `notify-send 超时（${SEND_TIMEOUT_MS}ms）未返回` });
      }, SEND_TIMEOUT_MS);
      child.on('error', (err) => {
        clearTimeout(timer);
        finish({ ok: false, reason: `无法执行 notify-send: ${err.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) return finish({ ok: true });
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

