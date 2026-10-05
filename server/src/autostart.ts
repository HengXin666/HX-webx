/**
 * 服务组自启动编排 —— 「服务端起来之后，把标了 autostart 的组也带起来」。
 *
 * ★ 这里必须先把一件事说清楚，否则整块逻辑会被误读（已写进 README 与决策记录）：
 *
 *   **开机自启 = 让服务端自己能被系统拉起来；组自启动 = 服务端起来之后顺带把服务也拉起。**
 *   两件事是分开的：
 *   1. 服务端自己：compose 的 `restart: unless-stopped` + Docker 服务 enabled（开机自启），
 *      容器一起来，服务端进程就在了 —— 这一层不需要本项目写任何代码。
 *   2. 服务组：服务端进程启动后，按组把成员服务逐个拉起。就是本文件干的事。
 *
 *   所以"允许自启动"这件事只有一个真正需要写代码的环节：**路径 B 的后半段**。
 *   曾经考虑过再加一条 `docker compose run --rm hx-webx-autostart` 的一次性编排容器，
 *   最后否掉了 —— 它解决不了任何 restart policy 解决不了的问题（见 note 的备选方案）。
 *
 * 三个必须记住的取舍：
 *  1. **默认不把 `hx-webx` 自己拉起来**。面板托管的自启进程与容器同属一个 cgroup
 *     （见 2026-09-14-panel-launch-services.md），让服务端去 nsenter 起自己 =
 *     把常驻服务绑在"自己启动了自己"这个循环上，且重启容器会连带杀掉它。
 *     只有显式设 `HX_WEBX_AUTOSTART_SELF=1`（宿主直跑场景）才做这件事。
 *  2. **不要覆盖用户手起的服务**。宿主上很多服务是终端/coded 起来的，端口上本来就有进程；
 *     自启动只负责"没人跑的"，已经有人跑的成员原样记账为 skipped 并说明。
 *  3. **不要抢开机**。容器 restart policy 在 Docker 一起来就触发，此时宿主自己的
 *     开机流程（systemd 单元、桌面自启）可能还没跑完，立刻抓端口容易撞车；
 *     所以 boot 触发有一小段宽限期，等不到就延后重试，而不是硬上。
 *
 * 决策与已否决方案见 .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GroupStore } from './groups.js';
import type { Registry } from './registry.js';
import type { GroupControl } from './groupControl.js';
import type { EventStore } from './events.js';
import type { AutostartMode, AutostartRunResult, GroupActionResult, ServiceGroup } from './types.js';
import { detectHostContext, type HostContext } from './launcher.js';

/**
 * boot 触发的宽限期：服务端启动后先等这么久再动服务组。
 * 为什么要有它，而不是"一起来就拉"—— 见文件头第 3 条。
 */
export const BOOT_GRACE_MS = 12_000;
/** 宽限期内最多重试几次（每次隔 5s），超了就如实报"放弃"，不无限重试 */
export const BOOT_MAX_ATTEMPTS = 12;

/** 自启动编排结果落盘（只留最近一次，供面板展示"上次自启干了什么"） */
export const AUTOSTART_STATE_VERSION = 1;

interface StateShape {
  version: number;
  last: AutostartRunResult | null;
}

export interface AutostartDeps {
  groups: GroupStore;
  registry: Registry;
  /** 组的批量启停（组逻辑已拆到 groupControl.ts） */
  groupControl: GroupControl;
  /** 服务端进程启动时刻（由 index.ts 传入，与 /api/info 的 bootedAt 同源） */
  bootedAt: number;
  dataDir: string;
  /**
   * 事件流（可选）。有它时每一轮编排都进事件流 —— 「上次编排」改从事件流现算,
   * 于是 `data/autostart.json` 那份独立落盘被废弃：少一个文件,
   * 少一处"这个文件记的和实际发生的不一致"。
   */
  events?: EventStore;
}

export class Autostart {
  /** 自启动执行方式，只探测一次（进程生命周期内不变） */
  readonly mode: AutostartMode;
  readonly detail: string;
  private readonly host: HostContext;
  private readonly stateFile: string;
  private last: AutostartRunResult | null = null;
  private running = false;
  /** 本轮 boot 编排已尝试次数（宽限期内重试用） */
  private bootAttempts = 0;
  /** 关掉自启动（HX_WEBX_AUTOSTART=0）—— 与组里的 autostart 字段是两回事：
   *  这里是"这个服务端实例还要不要做自启编排"，组字段是"这一组要不要被编排"。 */
  private readonly enabled: boolean;

  constructor(private deps: AutostartDeps) {
    this.host = detectHostContext();
    this.enabled = (process.env.HX_WEBX_AUTOSTART ?? '1') !== 'false';
    this.stateFile = join(deps.dataDir, 'autostart.json');

    if (existsSync('/.dockerenv') || existsSync('/run/.containerenv')) {
      this.mode = 'container-restart-policy';
      this.detail = this.enabled
        ? '容器 restart policy 拉起服务端后, 由服务端按组自启成员服务'
        : '自启编排已关闭 (HX_WEBX_AUTOSTART=0)';
    } else {
      this.mode = 'none';
      this.detail = this.enabled
        ? '服务端在宿主直跑, 自启编排可用; 但"开机"要另外交给 systemd 之类的机制把服务端拉起来'
        : '自启编排已关闭 (HX_WEBX_AUTOSTART=0)';
    }
    this.last = this.load();
  }

  private load(): AutostartRunResult | null {
    if (!existsSync(this.stateFile)) return null;
    try {
      const raw = JSON.parse(readFileSync(this.stateFile, 'utf-8')) as StateShape;
      if (raw.version !== AUTOSTART_STATE_VERSION) return null;
      return raw.last;
    } catch {
      return null;
    }
  }

  private persist(): void {
    try {
      mkdirSync(this.deps.dataDir, { recursive: true });
      const payload: StateShape = { version: AUTOSTART_STATE_VERSION, last: this.last };
      const tmp = `${this.stateFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
      renameSync(tmp, this.stateFile);
    } catch (err) {
      console.error('[autostart] 状态落盘失败:', (err as Error).message);
    }
  }

  getLast(): AutostartRunResult | null {
    return this.last;
  }

  /** 有没有活要干（面板据此决定要不要显示"自启"这一节） */
  hasWork(): boolean {
    return this.deps.groups.list().some((g) => g.autostart);
  }

  /**
   * 跑一轮自启编排。boot 触发时若还在宽限期内会返回 `deferred: true`（没做任何事），
   * 调用方（index.ts 的后台循环）据此稍后重试。
   */
  async run(trigger: 'boot' | 'manual'): Promise<AutostartRunResult> {
    const mode = this.mode;
    if (!this.enabled) {
      return this.record({
        at: Date.now(), trigger, mode, items: [], skippedGroups: [], deferred: false,
        note: '自启编排已关闭 (HX_WEBX_AUTOSTART=0)',
      });
    }
    if (this.running) {
      return {
        at: Date.now(), trigger, mode, items: [], skippedGroups: [], deferred: true,
        note: '上一轮自启编排还在执行, 本次跳过',
      };
    }

    // 宽限期：只在 boot 触发且是"容器被 restart policy 拉起来"时生效。
    // 手动触发（面板按钮 / API）永远立刻就干 —— 那是人明确要求的。
    if (trigger === 'boot') {
      const waited = Date.now() - this.deps.bootedAt;
      if (waited < BOOT_GRACE_MS) {
        this.bootAttempts += 1;
        return {
          at: Date.now(), trigger, mode, items: [], skippedGroups: [], deferred: true,
          note: `服务端刚启动 ${Math.round(waited / 1000)}s, 等宿主自己的开机流程跑完再拉起服务组`,
        };
      }
    }

    this.running = true;
    try {
      const groups = this.deps.groups.list();
      const skippedGroups = groups.filter((g) => !g.autostart).map((g) => g.name);
      const items: GroupActionResult[] = [];
      for (const g of groups) {
        if (!g.autostart) continue;
        // 组内成员可能已被注销：编排名单只认还在注册表里的
        const planned = g.members.filter((m) => this.deps.registry.has(m));
        if (planned.length === 0) {
          items.push({
            name: g.name,
            ok: true,
            items: [],
            summary: `跳过 ${g.name}: 组内没有可启动的已注册成员`,
          });
          continue;
        }
        const result = await this.deps.groupControl.startGroup(
          { ...g, members: planned },
          { source: 'autostart' },
        );
        items.push(result);
        console.log(`[autostart] ${result.summary}`);
      }
      const started = items.reduce((n, r) => n + r.items.filter((i) => i.action === 'started').length, 0);
      return this.record({
        at: Date.now(),
        trigger,
        mode,
        items,
        skippedGroups,
        deferred: false,
        note: started > 0
          ? `已自启 ${started} 个服务`
          : '没有需要自启的服务（要么已经在跑, 要么没配启动命令）',
      });
    } finally {
      this.running = false;
    }
  }

  private record(result: AutostartRunResult): AutostartRunResult {
    // deferred 的结果不落盘：它不代表"这一轮做过什么"，落盘会让面板显示一轮空动作
    if (!result.deferred) {
      this.last = result;
      this.persist();
      // 编排结果同时也进事件流：「上次编排」在面板上从事件流现算（见 ops 页），
      // 这样"重启后面板显示的自启结果"与"当时的真实动作"由同一份记录支撑。
      this.deps.events?.append({
        level: result.items.some((g) => !g.ok) ? 'warn' : 'info',
        type: 'autostart.run',
        message: result.note ?? `自启编排完成（${result.items.length} 组涉案）`,
        detail: {
          trigger: result.trigger,
          groups: result.items.length,
          skipped: result.skippedGroups.length,
          started: result.items.reduce((n, r) => n + r.items.filter((i) => i.action === 'started').length, 0),
        },
      });
    }
    return result;
  }

  /** 后台循环用：boot 编排还需不需要再试 */
  shouldRetryBoot(result: AutostartRunResult): boolean {
    if (!result.deferred) return false;
    return this.bootAttempts < BOOT_MAX_ATTEMPTS;
  }
}
