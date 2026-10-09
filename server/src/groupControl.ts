/**
 * 服务组的批量启停 —— 从 serviceControl.ts 拆出来的独立模块。
 *
 * 拆的理由只有一个: 单文件行数上限 (web 500 / py 300; ts 同 web, 见本仓
 * code_policy 门禁)。serviceControl.ts 原本把「单个服务的生命周期」与
 * 「组的批量编排」写在同一个类里, 加上看护埋点后就顶穿了上限。
 * 两者本来就是两件事: 组不持有进程, 它只是把已有 start()/stop() 按顺序打一遍
 * (见 groups.ts 的说明), 所以拆开之后没有任何语义被复制 —— 组逻辑仍然只调
 * ServiceControl 的公开方法, 进程语义依然只有一处。
 *
 * 决策见 .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md
 */
import type { ServiceControl } from './serviceControl.js';
import type { GroupStore } from './groups.js';
import type { Registry } from './registry.js';
import type {
  GroupActionItem,
  GroupActionResult,
  GroupMemberView,
  RegisteredService,
  ServiceGroup,
  ServiceGroupView,
} from './types.js';
import { checkHealth, serviceDirectUrl } from './processUtils.js';

export class GroupControl {
  constructor(
    private registry: Registry,
    private groups: GroupStore,
    private svc: ServiceControl,
  ) {}

  // ────────────────────────── 服务组：批量启停 ──────────────────────────
  //
  // 组本身不持有进程（见 groups.ts 的说明），所以"组在跑"这件事永远是从成员的
  // 运行态聚合出来的；一键启停也只是把已有的 start()/stop() 按顺序打一遍。
  // 这里没有任何新的进程语义 —— 这是刻意的：多一套组级的进程追踪，
  // 就多一处会和 runtime.json 失配的地方。
  //
  // 串行启动 / 反序停止 / 失败不中断的取舍见
  // .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md

  /**
   * 组装组的对外视图：成员逐个现算运行态，再聚合出整组状态。
   *
   * `probedOnline` 是路由层传进来的健康检查结果（服务端 3s 批量探活那份），
   * 组视图不自己再发一遍 HTTP —— 否则一次列表请求会变成 N 次探活。
   */
  buildGroupView(group: ServiceGroup, probedOnline: Map<string, boolean>): ServiceGroupView {
    const membersView: GroupMemberView[] = group.members.map((name) => {
      const svc = this.registry.get(name);
      if (!svc) {
        return { name, missing: true, online: false, runState: 'unknown' as const, canStart: false, canStop: false, reason: '注册项已不存在' };
      }
      const online = probedOnline.get(name) ?? false;
      const run = this.svc.buildRunView(svc, online);
      return {
        name,
        missing: false,
        online,
        runState: run.state,
        canStart: run.canStart,
        canStop: run.canStop,
        // 卡片 tooltip 用一句话解释"这个成员为什么动不了"：优先给启动受阻的原因
        // （运行中会显示"已在运行"），没配命令/环境不支持时同样落在这里；
        // 只有启动没问题时才退到停止侧的原因（如"不是面板启动的"）。
        reason: run.startBlockedReason ?? run.stopBlockedReason,
        port: svc.port,
        // 成员自己的网页地址: 前端组卡片点了要能直接开它, 而组视图此前只有 port,
        // 缺 protocol/host/path —— 不在这里下发, 前端就得为开个网页再拉一次列表。
        url: serviceDirectUrl(svc),
        workdir: svc.workdir,
        startCommand: svc.startCommand,
        ...(run.respawn ? { respawn: run.respawn } : {}),
      };
    });

    const registered = membersView.filter((m) => !m.missing);
    const onlineCount = registered.filter((m) => m.online).length;
    const runningCount = registered.filter((m) => m.runState === 'running').length;
    const anyFailed = registered.some((m) => m.runState === 'failed');
    return {
      ...group,
      membersView,
      total: registered.length,
      onlineCount,
      runningCount,
      empty: registered.length === 0,
      // "整组健康"的判据刻意保守：得有活的，且没有成员是"启动失败"状态。
      // 只看 online 会把「一半在跑一半崩了」报成健康；只看 running 又会把没配
      // startCommand 但本来就在跑的服务漏掉。
      healthy: runningCount > 0 && !anyFailed,
      canStartAll: registered.some((m) => m.canStart),
      canStopAll: registered.some((m) => m.canStop),
    };
  }

  /**
   * 服务是不是"面板自己"。自启动默认不碰它（见 autostart.ts 文件头第 1 条）：
   * 让服务端 nsenter 去启动自己所在的容器，是把常驻服务绑在一个自指的循环上。
   */
  isSelfService(svc: RegisteredService): boolean {
    const explicit = (process.env.HX_WEBX_SELF_SERVICE ?? '').trim().toLowerCase();
    if (explicit && explicit === svc.name.toLowerCase()) return true;
    const wd = (svc.workdir ?? '').replace(/\\/g, '/').toLowerCase();
    return wd.includes('/hx-webx') || wd.includes('hx-webx/');
  }

  /** 允许自启自己（默认关闭，只有服务端宿主直跑时才合理） */
  /** 允许自启自己（默认关闭；见 autostart.ts 文件头第 1 条） */
  static selfAutostartAllowed(): boolean {
    return (process.env.HX_WEBX_AUTOSTART_SELF ?? '0') === '1';
  }

  /**
   * 一键启动整组：**按 members 的顺序串行**，每个都等端口就绪再起下一个。
   *
   * 为什么串行而不并发：组存在的理由就是"前端依赖后端先起来"。
   * 并发启动会把这个顺序抹掉，等于把组降级成"批量按钮"。
   * 代价是整组耗时是各成员之和 —— 组通常只有两三个成员，这个代价买顺序很划算。
   *
   * 失败不中断后续成员：一个服务挂掉时，用户更需要看到"其余几个起来了、
   * 哪一个为什么没起来"，而不是整组停在那里。
   */
  async startGroup(
    group: ServiceGroup,
    opts: { source?: 'user' | 'autostart' } = {},
  ): Promise<GroupActionResult> {
    const items: GroupActionItem[] = [];
    const autostart = opts.source === 'autostart';

    for (const name of group.members) {
      const svc = this.registry.get(name);
      if (!svc) {
        items.push({ name, ok: false, action: 'failed', message: '服务不存在（组里留着已注销的名字）' });
        continue;
      }
      if (autostart && this.isSelfService(svc) && !GroupControl.selfAutostartAllowed()) {
        items.push({
          name, ok: true, action: 'skipped',
          message: 'HX-Webx 自己由容器 restart policy 负责拉起，自启编排不碰它（要改设 HX_WEBX_AUTOSTART_SELF=1）',
        });
        continue;
      }
      const run = this.svc.buildRunView(svc, false);
      if (run.state === 'running') {
        items.push({ name, ok: true, action: 'skipped', message: '已在运行' });
        continue;
      }
      if (!run.canStart) {
        // 「端口被占用」必须再分一层，否则最常见的场景会被误报成失败：
        //  (a) 端口上有进程 + 健康检查通过 —— 服务**其实已经在跑**，只是不是面板起的。
        //      宿主上这极其常见（用户在终端起的）。对用户来说它就是"已经在运行"，
        //      报成失败会让整组看起来挂了一半，而实际上一键启动只差另一个成员。
        //  (b) 端口被占 + 健康检查不通 —— 真的起不来，如实报失败并把占用者带出来。
        const occupied = (run.startBlockedReason ?? '').includes('已被占用');
        if (occupied) {
          const healthy = await checkHealth(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', 2000);
          if (healthy) {
            items.push({
              name,
              ok: true,
              action: 'skipped',
              message: autostart
                ? `已在运行（端口 ${svc.port} 上是别的进程且健康检查通过），自启动不接管`
                : `已在运行（端口 ${svc.port} 上不是面板启动的进程，面板不接管）`,
            });
          } else {
            items.push({ name, ok: false, action: 'failed', message: `${run.startBlockedReason}；且健康检查未通过` });
          }
          continue;
        }
        // 其余"不能启动"都是配置/环境问题（没配命令、通道不可用…）：
        // 自启编排把它记成跳过（不是运行期故障），用户手动触发则如实报失败。
        items.push({
          name,
          ok: autostart,
          action: autostart ? 'skipped' : 'failed',
          message: run.startBlockedReason ?? '不可启动',
        });
        continue;
      }
      try {
        const r = await this.svc.start(svc, { via: autostart ? 'autostart' : 'panel' });
        items.push({
          name,
          ok: true,
          action: 'started',
          message: r.online
            ? `已启动 (PID ${r.pid}, ${r.readyMs ?? '?'}ms 就绪)`
            : `已启动 (PID ${r.pid})，但端口未在宽限期内就绪`,
          online: r.online,
          readyMs: r.readyMs,
        });
      } catch (err) {
        // start() 的失败信息里常带多行日志尾巴，压成一行给组汇总用
        const msg = (err as Error).message.split('\n')[0] ?? '启动失败';
        items.push({ name, ok: false, action: 'failed', message: msg });
      }
    }

    return { name: group.name, ok: items.every((i) => i.ok), items, summary: summarize('启动', group.name, items) };
  }

  /**
   * 一键停止整组：**按启动顺序的反序**停（先停前端，再停后端）。
   *
   * stop 的语义没有放宽：只停面板托管的进程组。成员是用户手工起的，
   * 这里如实记成 skipped 并说明"面板没托管它"，而不是退回按端口乱杀。
   */
  async stopGroup(group: ServiceGroup): Promise<GroupActionResult> {
    const items: GroupActionItem[] = [];
    for (const name of [...group.members].reverse()) {
      const svc = this.registry.get(name);
      if (!svc) {
        items.push({ name, ok: false, action: 'failed', message: '服务不存在（组里留着已注销的名字）' });
        continue;
      }
      const run = this.svc.buildRunView(svc, false);
      if (!run.managed) {
        items.push({ name, ok: true, action: 'skipped', message: '不是面板启动的，组停止不碰它（要按端口清理用「杀死」）' });
        continue;
      }
      if (run.state !== 'running') {
        items.push({ name, ok: true, action: 'skipped', message: '已经不在运行' });
        continue;
      }
      try {
        const r = await this.svc.stop(svc, 'SIGTERM');
        items.push({ name, ok: r.ok, action: r.ok ? 'stopped' : 'failed', message: r.message });
      } catch (err) {
        items.push({ name, ok: false, action: 'failed', message: (err as Error).message.split('\n')[0] ?? '停止失败' });
      }
    }
    return { name: group.name, ok: items.every((i) => i.ok), items, summary: summarize('停止', group.name, items) };
  }

  /** 读日志尾巴（前端「日志」弹窗） */
}

/**
 * 把成员的逐条结果压成一句给 toast 看的话。
 *
 * 刻意把"跳过"和"失败"分开数：一组两个服务，一个已经在跑、一个起不来，
 * 说成"启动 0 个，失败 1 个"比"部分成功"有用得多 —— 前者能直接定位。
 */
function summarize(verb: '启动' | '停止', group: string, items: GroupActionItem[]): string {
  const started = items.filter((i) => i.action === (verb === '启动' ? 'started' : 'stopped')).length;
  const skipped = items.filter((i) => i.action === 'skipped').length;
  const failed = items.filter((i) => !i.ok).length;
  const parts = [`${verb} ${started} 个`];
  if (skipped > 0) parts.push(`跳过 ${skipped} 个`);
  if (failed > 0) parts.push(`失败 ${failed} 个: ${items.filter((i) => !i.ok).map((i) => `${i.name}(${i.message})`).join('; ')}`);
  return `${group}: ${parts.join(', ')}`;
}

