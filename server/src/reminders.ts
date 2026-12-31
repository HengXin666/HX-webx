import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { loadVersioned, ReadOnlyStoreError, versionKey, writeAtomic, type RawFile, type VersionedLoad } from './versionedJson.js';
import { join } from 'node:path';
import type { Notifier, NotifyResult } from './notify.js';
import { buildNsenterArgs, hostPath, type HostContext } from './launcher.js';
import type { EventStore } from './events.js';

/**
 * 定时提醒 —— 「隔 N 分钟提醒我做某事，而且这条通知必须我自己关掉」。
 *
 * ## 三条需求决定了实现形状（都是实测，不是猜）
 *
 * 1. **"只能手动关闭"** → 通知用 `-u critical -t 0`（实测 KDE 只对 critical 忽略超时），
 *    并 `-w` 等到用户真的关掉它。子进程会一直挂着直到那一刻 —— 所以超时上限是 24h，
 *    不是别人用的 5s。
 * 2. **"要能发声音"** → 两条路都走（见 `sound`）：
 *    · 通知自带音效（`sound-file` hint）：由通知守护进程播放，最省事；
 *    · 独立播放器：**通知音在 KDE 里可能被用户静音**，那样"提醒"就只剩视觉，
 *      而用户明确要的是"提醒"。所以另起一个播放进程作为兜底。
 *    播放器在**宿主**上（容器里没有 paplay），所以经 nsenter 执行 —— 与 notify.ts 同一套通路。
 * 3. **"音效/内容/图标可自定义"** → 每个提醒独立存这三样，面板可改。
 *    图标既接受库存图标名，也接受文件路径（实测 KDE 能显示 SVG）。
 *
 * ## 为什么播放器要"按序探测"而不是写死 paplay
 *
 * 本机有 paplay/aplay/mpv/ffplay/pw-play/play 六个，但它们**不是同一个后端**：
 * paplay 走 PulseAudio，pw-play 走 PipeWire，aplay 直接抢 ALSA 设备。
 * 写死一个，换台机器或换音频栈就哑了。这里按"对桌面最友好 → 最底层"的顺序探第一个存在的。
 *
 * ## 播放时长的处理
 *
 * 不阻塞等待播放结束（提醒该立刻返回），但**记下子进程句柄**，
 * 在停止/删除提醒时一并收掉 —— 否则一个 3 分钟的音频会在提醒关掉之后继续响。
 */

export interface ReminderSound {
  /**
   * - `system`: 用系统自带音效（`file` 给绝对路径，或 `name` 给 freedesktop 音效名）
   * - `none`: 不出声
   */
  kind: 'system' | 'none';
  /** 宿主视角的音频文件绝对路径 */
  file?: string;
}

/**
 * 谁来响: `webx` 自己弹通知并放声音; `island` 交给 HX-Island, webx 只算到期时刻,
 * 由岛响完后 `POST /:id/fired` 写回 (见 .agents/notes/implemented/feature/2026-12-27-reminder-deliver-island.md)
 */
export type ReminderDeliver = 'webx' | 'island';
export const REMINDER_DELIVERS: readonly ReminderDeliver[] = ['webx', 'island'];

export interface Reminder {
  id: string;
  name: string;
  enabled: boolean;
  /** 间隔（分钟）。下限 1 —— 更密会先把通知守护进程惹毛 */
  intervalMinutes: number;
  title: string;
  body: string;
  /** 库存图标名或宿主视角文件路径 */
  icon?: string;
  sound: ReminderSound;
  /** 通知气泡是否永不自动消失（"只能手动关闭"的核心） */
  sticky: boolean;
  /** 旧文件没有这个字段, 读盘时补成 `webx` */
  deliver: ReminderDeliver;
  createdAt: number;
  updatedAt: number;
  /** 上次触发时刻（重启后据此判断是否该补发 —— 见 nextDueAt 的说明） */
  lastFiredAt: number | null;
  /** 触发次数（面板显示"已提醒 N 次"） */
  fireCount: number;
}

export type ReminderInput = Partial<Omit<Reminder, 'id' | 'createdAt' | 'updatedAt' | 'fireCount'>> & {
  name: string;
};

export const REMINDERS_VERSION = 1;

/** A file without a version key has the v1 shape: the key was there from the first release */
const SPEC = { current: REMINDERS_VERSION, migrations: { 0: (raw: RawFile) => raw }, versionOf: versionKey('version') };

/** 间隔下限。1 分钟：再密就该用别的机制了，而不是把通知当闹钟刷 */
export const MIN_INTERVAL_MINUTES = 1;
/** 扫描节拍。10s 足够准（提醒本来就不需要秒级）且几乎不耗资源 */
const TICK_MS = 10_000;

/**
 * 播放器 pid 文件的存放目录（**宿主视角**）。
 *
 * 放在宿主用户目录下而不是 `/tmp`: 容器与宿主的 `/tmp` 不是同一个
 * （容器有自己的 mount namespace）, 落在那儿宿主侧读不到, 精确 kill 就失效了。
 *
 * 路径从 host context 推（`host.home`），**不写死 /home/hx** —— 写死换台机器就哑。
 */
function hostRunDir(host: HostContext): string {
  return `${host.home}/.hxwebx/run`;
}

export interface ReminderEngineOptions {
  dataDir: string;
  notifier: Notifier;
  host: HostContext;
  events?: EventStore;
}

export class ReminderEngine {
  private file: string;
  private items: Reminder[] = [];
  /** Top-level keys this version does not know, and entries it cannot read; both written back untouched */
  private extra: RawFile = {};
  private rejected: unknown[] = [];
  readonly loadInfo: VersionedLoad;
  private timer: NodeJS.Timeout | null = null;
  /** 正在播放的音频进程（id -> 每次播放的句柄列表），停止提醒时要一并收掉 */
  private players = new Map<string, ReturnType<typeof spawn>[]>();
  /** 正在等待用户关闭的通知子进程在 notify.ts 里；这里只记"提醒正在响"，防重复触发 */
  private firing = new Set<string>();

  constructor(private opts: ReminderEngineOptions) {
    mkdirSync(opts.dataDir, { recursive: true });
    this.file = join(opts.dataDir, 'reminders.json');
    this.loadInfo = loadVersioned(this.file, SPEC, 'version');
    this.load();
  }

  /**
   * Reminders are typed by the user and exist nowhere else, so an older file is migrated (with .bak-v<N>) and a
   * newer or unreadable one is kept read-only: they still fire, but nothing is written until a webx that
   * understands the file runs again.
   * See .agents/notes/implemented/architecture/2027-01-01-versioned-state-files.md
   */
  private load(): void {
    const l = this.loadInfo;
    if (l.state === 'absent' || !l.body) return;
    const { version: _v, updatedAt: _u, reminders, ...extra } = l.body;
    this.extra = extra;
    for (const r of Array.isArray(reminders) ? reminders : []) {
      if (r && typeof r === 'object' && typeof (r as Reminder).id === 'string') {
        // deliver is an optional field added later; files without it mean webx
        this.items.push({ ...(r as Reminder), deliver: (r as Reminder).deliver === 'island' ? 'island' : 'webx' });
      } else {
        this.rejected.push(r);
      }
    }
    if (l.state === 'ok' && l.migratedFrom !== null) this.persist();
  }

  /** Why edits are refused, or null */
  get readOnly(): string | null {
    return this.loadInfo.state === 'readOnly' ? this.loadInfo.reason : null;
  }

  private assertWritable(): void {
    if (this.readOnly) throw new ReadOnlyStoreError(this.readOnly);
  }

  /** Firing bookkeeping on a read-only file stays in memory */
  private persist(): void {
    if (this.readOnly) return;
    try {
      const payload = JSON.stringify(
        { ...this.extra, version: REMINDERS_VERSION, updatedAt: Date.now(), reminders: [...this.items, ...this.rejected] },
        null,
        2,
      );
      writeAtomic(this.file, payload);
    } catch (err) {
      console.error('[reminders] 落盘失败:', (err as Error).message);
    }
  }

  list(): Reminder[] {
    return this.items.slice().sort((a, b) => a.createdAt - b.createdAt);
  }

  get(id: string): Reminder | undefined {
    return this.items.find((r) => r.id === id);
  }

  create(input: ReminderInput): Reminder {
    this.assertWritable();
    const now = Date.now();
    const r: Reminder = {
      id: `rem_${now.toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
      name: input.name,
      enabled: input.enabled ?? true,
      intervalMinutes: Math.max(MIN_INTERVAL_MINUTES, Math.round(input.intervalMinutes ?? 40)),
      title: input.title ?? input.name,
      body: input.body ?? '',
      icon: input.icon,
      sound: input.sound ?? { kind: 'system', file: DEFAULT_SOUND_FILE },
      sticky: input.sticky ?? true,
      deliver: input.deliver === 'island' ? 'island' : 'webx',
      createdAt: now,
      updatedAt: now,
      // 新建时把"上次触发"设成**现在**，于是首次提醒在一个间隔之后
      // —— 而不是立刻弹一条（那会让你以为功能坏了）。
      lastFiredAt: now,
      fireCount: 0,
    };
    this.items = [...this.items, r];
    this.persist();
    this.opts.events?.append({
      level: 'info',
      type: 'reminder.created',
      message: `新建提醒「${r.name}」每 ${r.intervalMinutes} 分钟`,
      detail: { id: r.id, intervalMinutes: r.intervalMinutes },
    });
    return r;
  }

  update(id: string, patch: Partial<ReminderInput>): Reminder | null {
    this.assertWritable();
    const all = this.items.slice();
    const i = all.findIndex((r) => r.id === id);
    if (i < 0) return null;
    const prev = all[i]!;
    const next: Reminder = {
      ...prev,
      ...patch,
      id: prev.id,
      createdAt: prev.createdAt,
      updatedAt: Date.now(),
      fireCount: prev.fireCount,
      lastFiredAt: prev.lastFiredAt,
    };
    if (patch.intervalMinutes !== undefined) {
      next.intervalMinutes = Math.max(MIN_INTERVAL_MINUTES, Math.round(patch.intervalMinutes));
    }
    all[i] = next;
    this.items = all;
    this.persist();
    return next;
  }

  remove(id: string): boolean {
    this.assertWritable();
    const all = this.items.slice();
    const next = all.filter((r) => r.id !== id);
    if (next.length === all.length) return false;
    this.stopSound(id);
    this.items = next;
    this.persist();
    this.opts.events?.append({
      level: 'info',
      type: 'reminder.deleted',
      message: `删除提醒「${this.get(id)?.name ?? id}」`,
      detail: { id },
    });
    return true;
  }

  /**
   * 判断某个提醒此刻该不该响。
   *
   * 判据只有一条: `now - lastFiredAt >= interval`。
   * 刻意**不**记录"下次该响的时刻"：那种写法在服务端重启（本容器会被频繁重建）
   * 之后会积压一堆过期时刻, 于是开机瞬间连响 N 条 —— 而"错过就跳过、从当前重新计时"
   * 才是提醒该有的语义（你不需要被补发昨天漏掉的 36 次喝水提醒）。
   */
  private dueAt(r: Reminder, now: number): boolean {
    if (!r.enabled) return false;
    if (r.deliver === 'island') return false; // 岛自己按同一判据排程并响, webx 不出声也不记次
    if (this.firing.has(r.id)) return false; // 上一条还没被关掉，不叠发
    const last = r.lastFiredAt ?? r.createdAt;
    return now - last >= r.intervalMinutes * 60_000;
  }

  /** 触发一次提醒（面板「立即提醒」与调度器走同一个入口） */
  async fire(id: string, via: 'schedule' | 'manual' = 'schedule'): Promise<NotifyResult & { reminderId: string }> {
    const r = this.get(id);
    if (!r) return { ok: false, reason: '提醒不存在', reminderId: id };

    this.firing.add(r.id);
    // 先记时间/计数再发: 即使发送失败, 也不该在下一拍立刻重试到刷屏
    // (失败会被记进事件流, 不会静默)。
    {
      const all = this.items.slice();
      const i = all.findIndex((x) => x.id === id);
      if (i >= 0) {
        all[i] = { ...all[i]!, lastFiredAt: Date.now(), fireCount: all[i]!.fireCount + 1 };
        this.items = all;
        this.persist();
      }
    }

    // 音效先起（不等它）—— 用户要的是"提醒"，声音比气泡更容易被注意到
    this.playSound(r);

    const hints: Array<{ type: string; name: string; value: string }> = [];
    // 通知自带的音效：桌面能响就更好；响不了还有上面那条独立播放兜底。
    //
    // 这里**绝不能**用 hostPath() 包一层。sound.file 存的就是宿主视角路径
    //   （见类型注释），而 hint 的值最终交给**宿主的通知守护进程**去解析 ——
    //   它按自己的 mount namespace 看文件，`/proc/1/root/...` 在它眼里不存在
    //   （实测：宿主上访问该路径报"权限不够"）。
    //   这与 notify.ts 里 hostPath/execPath 的分工是同一条规矩：
    //   **存在性检查**（容器内判）用 hostPath，**交给宿主进程用的路径**用原样值。
    if (r.sound.kind === 'system' && r.sound.file) {
      hints.push({ type: 'string', name: 'sound-file', value: r.sound.file });
    }
    // 图标同理：库存名原样传；文件路径也原样传（宿主视角），不包 hostPath
    const icon = r.icon;

    const result = await this.opts.notifier
      .send({
        title: r.title,
        body: r.body,
        // critical 是**必须**的: 实测只有它能让 KDE 忽略超时(配合 -t 0 才是"永不自动消失")
        urgency: r.sticky ? 'critical' : 'normal',
        icon,
        expireMs: r.sticky ? 0 : undefined,
        // 给一个明确的关闭按钮: 只靠"点气泡角落的 ×"对关键提醒太隐晦
        actions: r.sticky ? [{ name: 'dismiss', label: '知道了，关闭提醒' }] : undefined,
        wait: r.sticky,
        waitTimeoutMs: 24 * 3600_000,
        hints,
        tag: `reminder:${r.id}`,
      })
      .finally(() => {
        this.firing.delete(r.id);
        // 通知结束了(用户关掉/点了按钮/超时) -> **立刻停掉音效**。
        //
        // 这是上一版漏掉的一步, 而且漏得很要紧: 用户点了「知道了，关闭提醒」,
        // 通知气泡确实消失了, 但**音频继续响**——因为 `stopSound` 只在删除提醒时调用,
        // 关闭通知这条路上根本没人管播放器。表现得像"关不掉的声音"。
        // 判据错在: 我把"关通知"与"关声音"当成两件独立的事, 但对用户它们是一件事
        // ——点关闭就是"我不想再被提醒了", 包括不想再听。
        this.stopSound(r.id);
      });

    this.opts.events?.append({
      level: 'info',
      type: 'reminder.fired',
      message:
        `提醒「${r.name}」已触发` +
        (via === 'manual' ? '（手动）' : '') +
        (result.selectedAction ? ` · 用户已确认关闭` : result.closed === 'closed' ? ' · 用户已关闭' : ''),
      detail: {
        id: r.id,
        ok: result.ok,
        closed: result.closed ?? null,
        reason: result.reason ?? null,
      },
    });
    return { ...result, reminderId: r.id };
  }

  /**
   * 岛响过一次后写回: lastFiredAt = at (缺省现在, 不晚于现在), fireCount + 1。
   * 与 fire() 记账同一形状, 于是 view() 的 nextInMs 和面板计数对两种 deliver 一致
   */
  markFired(id: string, at?: number): Reminder | null {
    const all = this.items.slice();
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const now = Date.now();
    const when = at === undefined ? now : Math.min(at, now);
    const next = { ...all[i]!, lastFiredAt: when, fireCount: all[i]!.fireCount + 1 };
    all[i] = next;
    this.items = all;
    this.persist();
    this.opts.events?.append({
      level: 'info',
      type: 'reminder.fired',
      message: `提醒「${next.name}」已由灵动岛触发`,
      detail: { id, via: 'island', at: when },
    });
    return next;
  }

  /**
   * 播放音效。**不等待播放结束**（提醒要立刻返回），但记下句柄以便停止时收掉。
   *
   * 播放器在宿主上，容器内没有 —— 所以命令要经 nsenter 跑，与 notify.ts 同一套。
   */
  private playSound(r: Reminder): void {
    if (r.sound.kind !== 'system' || !r.sound.file) return;
    const file = r.sound.file;
    const player = this.pickPlayer();
    if (!player) {
      this.opts.events?.append({
        level: 'warn',
        type: 'reminder.fired',
        message: `提醒「${r.name}」音效未播放: 宿主上找不到可用的音频播放器`,
        detail: { id: r.id, tried: PLAYER_ORDER.join(',') },
      });
      return;
    }
    const host = this.opts.host;
    // file 是宿主视角路径, 而播放器经 nsenter 跑在宿主上 -> **原样传**, 不能包 hostPath
    // (包了它按自己的 mount ns 看就是 /proc/1/root/... 不存在)。
    // 与 pickPlayer 的分工: 那里是**容器内**判存在性, 所以那边要 hostPath。
    //
    // 桌面环境变量必须注入 (复用 notifier 探测到的那一份)。
    //   实测 (2026-10-05): 只传 HOME 时 paplay 报
    //   `Connection refused / pa_context_connect() failed` 退出 1 ——
    //   **声音一次都没响过**, 而通知气泡完全正常, 所以看起来像"功能是好的"。
    //   根因是 PulseAudio 的 socket 地址在 XDG_RUNTIME_DIR 里。
    //   这段探测逻辑 notify.ts 已经写全了（含 XAUTHORITY 每会话随机、总线 socket
    //   存在性校验），这里**复用它**而不是另写一份 —— 两个调用方各自实现同一件事,
    //   迟早一个对了一个漏了, 这次漏的就是它。
    const desktopEnv = this.opts.notifier.desktopEnv();
    const envPrefix = desktopEnv
      ? Object.entries(desktopEnv)
          .map(([k, v]) => `${k}=${shq(v)}`)
          .join(' ')
      : '';

    // 播放器要把自己的 pid 落盘, 这样**宿主侧才杀得掉它**。
    //
    // 为什么不能靠 kill 容器里的子进程句柄: 播放是经 nsenter 落到宿主的,
    // 我们 spawn 到的是 `nsenter` 这个进程; 真正的 `paplay` 是它在宿主上 fork 出来的
    // 后代 —— SIGTERM 发给 nsenter **不会**传到 paplay, 于是"点了关闭声音还在响"。
    // 落 pid 之后就能精确 kill 到那个 pid（见 stopSound）。
    //
    // 写法上 `echo $$ > …; exec …` 是关键: `$$` 是 bash 的 pid, 而 `exec` 让 bash
    // **原地**变成 paplay —— 所以记下来的那个 pid 恰好就是 paplay 自己的 pid。
    // 不加 exec 的话记下的是 bash, kill 它同样不碰 paplay。
    const pidFile = `${hostRunDir(host)}/${r.id}.pid`;
    // 目录要先在宿主上存在（`echo $$ >` 不会自己建目录）。
    // 经 nsenter mkdir 一次; -p 保证幂等, 失败也不阻断播放。
    this.ensureHostRunDir(host);
    const inner =
      `echo $$ > ${shq(pidFile)}; exec ${shq(player)} ${shq(file)}`;
    const cmdline = `${envPrefix ? envPrefix + ' ' : ''}/bin/bash -c ${shq(inner)}`;

    let bin = '/bin/bash';
    let args: string[] = ['-c', inner];
    let spawnEnv: NodeJS.ProcessEnv = { ...process.env };
    if (host.mode === 'container-nsenter') {
      bin = '/usr/bin/nsenter';
      args = buildNsenterArgs(host, host.home, cmdline);
      // 容器侧只需要 PATH 找 nsenter; 桌面变量由 cmdline 里的 env 前缀交给宿主侧
      spawnEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin' };
    }
    try {
      const child = spawn(bin, args, { stdio: 'ignore', env: spawnEnv });
      const list = this.players.get(r.id) ?? [];
      list.push(child);
      this.players.set(r.id, list);
      child.on('close', () => {
        const cur = this.players.get(r.id) ?? [];
        this.players.set(r.id, cur.filter((c) => c !== child));
      });
      child.on('error', () => {
        /* 播放失败不影响提醒本身 */
      });
    } catch {
      /* 同上：出声只是增强，不是提醒成立的前提 */
    }
  }

  /** 按"对桌面最友好 -> 最底层"探测第一个存在的播放器（只查宿主） */
  private pickPlayer(): string | null {
    const host = this.opts.host;
    // 缓存: 探测要穿越 /proc/1/root, 每 40 分钟一次虽不贵, 但没必要每次重探
    if (this.playerCache !== undefined) return this.playerCache;
    for (const p of PLAYER_ORDER) {
      try {
        // 用 hostPath 判断存在性; 执行时用宿主视角路径 (与 notify.ts 同一规矩)
        if (existsSync(hostPath(host, p))) {
          this.playerCache = p;
          return p;
        }
      } catch {
        /* 忽略, 试下一个 */
      }
    }
    this.playerCache = null;
    return null;
  }
  private playerCache: string | null | undefined = undefined;

  /**
   * 确保宿主的 pid 目录存在（幂等）。
   *
   * 为什么要单独做: 播放命令是 `echo $$ > <file>; exec paplay …`, 而
   * `echo >` **不会**自动建父目录 —— 目录不存在时那一步静默失败(重定向报错但不影响
   * `exec` 执行), 结果是**声音响了但 pid 没落盘**, 于是关不掉: 恰好是最难查的形态
   * (表现与"代码没写 kill"一模一样)。
   */
  private ensureHostRunDir(host: HostContext): void {
    const dir = hostRunDir(host);
    try {
      if (host.mode === 'container-nsenter') {
        // 容器内先看宿主路径在不在, 不在就经 nsenter 建
        if (!existsSync(hostPath(host, dir))) {
          spawn('/usr/bin/nsenter', buildNsenterArgs(host, host.home, `/bin/mkdir -p ${dir}`), {
            stdio: 'ignore',
            env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
          });
        }
        return;
      }
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    } catch {
      /* 建不出来就靠"句柄 kill"兜底 */
    }
  }

  /**
   * 停止某个提醒正在播放的音效。
   *
   * ## 为什么必须按 pid 杀, 而不是 kill 那个 spawn 出来的子进程
   *
   * 播放经 nsenter 落到宿主, 我们 spawn 到的是 `nsenter`; 真正的 `paplay`
   * 是它在宿主上 fork 的后代。**SIGTERM 发给 nsenter 不会传到 paplay** ——
   * 这正是"用户点了关闭、通知没了、但声音继续响"的根因。
   * 所以播放时用 `echo $$ > pidfile; exec paplay` 把 paplay 自己的 pid 落盘,
   * 停止时读出来、经 nsenter 精确 kill。
   *
   * 两条都做: 句柄 kill 收掉 nsenter, pid kill 收掉宿主上的播放器。
   */
  stopSound(id: string): void {
    // ① 容器侧的 nsenter 句柄
    const list = this.players.get(id);
    if (list) {
      for (const c of list) {
        try {
          c.kill('SIGTERM');
        } catch {
          /* 已退出 */
        }
      }
      this.players.delete(id);
    }

    // ② 宿主侧的播放器 (关键那一步)
    const host = this.opts.host;
    const pidFile = `${hostRunDir(host)}/${id}.pid`;
    let pid = '';
    try {
      const p = hostPath(host, pidFile);
      if (existsSync(p)) pid = readFileSync(p, 'utf-8').trim();
    } catch {
      /* 读不到就算了 */
    }
    if (/^\d+$/.test(pid)) {
      // 先 TERM(让音频淡出), 再补一刀 KILL —— 有些后端忽略 TERM。
      for (const sig of ['TERM', 'KILL']) {
        const cmd = `/bin/kill -${sig} ${pid} 2>/dev/null || true`;
        try {
          const args =
            host.mode === 'container-nsenter'
              ? buildNsenterArgs(host, host.home, cmd)
              : ['-c', cmd];
          const bin = host.mode === 'container-nsenter' ? '/usr/bin/nsenter' : '/bin/bash';
          spawn(bin, args, { stdio: 'ignore', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
        } catch {
          /* 已退出 */
        }
      }
    }
    try {
      const p = hostPath(host, pidFile);
      if (existsSync(p)) unlinkSync(p);
    } catch {
      /* 清理失败无害 */
    }
  }

  /** 列出可用的音效（面板下拉用）。都取宿主路径，且实测存在才给。 */
  availableSounds(): Array<{ label: string; file: string }> {
    const host = this.opts.host;
    const out: Array<{ label: string; file: string }> = [];
    for (const s of SOUND_CHOICES) {
      try {
        if (existsSync(hostPath(host, s.file))) out.push(s);
      } catch {
        /* 跳过 */
      }
    }
    return out;
  }

  /** 面板视图：附上"还有多久响" */
  view(): Array<Reminder & { nextInMs: number; soundAvailable: boolean }> {
    const now = Date.now();
    return this.list().map((r) => {
      const last = r.lastFiredAt ?? r.createdAt;
      const nextInMs = Math.max(0, r.intervalMinutes * 60_000 - (now - last));
      return { ...r, nextInMs, soundAvailable: this.soundExists(r) };
    });
  }

  private soundExists(r: Reminder): boolean {
    if (r.sound.kind !== 'system' || !r.sound.file) return false;
    try {
      return existsSync(hostPath(this.opts.host, r.sound.file));
    } catch {
      return false;
    }
  }

  /** 起调度器。幂等：重复调用不会起两个循环。 */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    // unref: 调度器不该拖住进程退出（服务端 close 时要能干净地走）
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const id of [...this.players.keys()]) this.stopSound(id);
  }

  /** 一拍：把所有到期的提醒发出去 */
  async tick(): Promise<number> {
    const now = Date.now();
    const due = this.items.filter((r) => this.dueAt(r, now));
    // 串行发: 同时弹一堆通知会被 KDE 拒收, 而且用户也读不过来
    for (const r of due) {
      await this.fire(r.id, 'schedule');
    }
    return due.length;
  }
}

/** 探测顺序: PulseAudio -> PipeWire -> ALSA -> ffmpeg 系 -> 兜底 */
const PLAYER_ORDER = [
  '/usr/bin/paplay',
  '/usr/bin/pw-play',
  '/usr/bin/aplay',
  '/usr/bin/mpv',
  '/usr/bin/ffplay',
  '/usr/bin/play',
];

/**
 * 默认音效：系统的"完成"提示音。
 * 它短、明亮、不刺耳 —— 一天要听十几次的东西不该是惊吓音效。
 */
export const DEFAULT_SOUND_FILE = '/usr/share/sounds/freedesktop/stereo/complete.oga';

/** 面板可选的音效（全部实测存在于本机 freedesktop 主题） */
export const SOUND_CHOICES: Array<{ label: string; file: string }> = [
  { label: '清脆完成音 (默认)', file: '/usr/share/sounds/freedesktop/stereo/complete.oga' },
  { label: '消息提示音', file: '/usr/share/sounds/freedesktop/stereo/message-new-instant.oga' },
  { label: '服务登录音', file: '/usr/share/sounds/freedesktop/stereo/service-login.oga' },
  { label: '提示铃', file: '/usr/share/sounds/freedesktop/stereo/bell.oga' },
  { label: '闹钟', file: '/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga' },
  { label: '消息音 (柔和)', file: '/usr/share/sounds/freedesktop/stereo/message.oga' },
];

/** 单引号安全包裹（与 notify.ts 同一实现，命令里带引号也不能被穿透） */
function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
