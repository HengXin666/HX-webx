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
   * Starts members in order, each waiting for its port. A member is skipped when it already runs:
   * the real probe decides, because a view computed without one reads every live service as degraded
   */
  async startGroup(group: ServiceGroup): Promise<GroupActionResult> {
    const items: GroupActionItem[] = [];
    for (const name of group.members) {
      const svc = this.registry.get(name);
      if (!svc) {
        items.push({ name, ok: false, action: 'failed', message: '服务不存在（组里留着已注销的名字）' });
        continue;
      }
      const online = await checkHealth(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', 2000);
      const run = this.svc.buildRunView(svc, online, { withLog: false });
      if (run.state === 'running' || online) {
        items.push({ name, ok: true, action: 'skipped', message: run.managed ? '已在运行' : `已在运行（端口 ${svc.port} 上不是面板启动的进程）` });
        continue;
      }
      if (!run.canStart && run.state !== 'degraded') {
        items.push({ name, ok: false, action: 'failed', message: run.startBlockedReason ?? '不可启动' });
        continue;
      }
      try {
        const r = await this.svc.start(svc, { via: 'panel' });
        items.push({
          name,
          ok: true,
          action: 'started',
          message: r.online ? `已启动 (PID ${r.pid}, ${r.readyMs ?? '?'}ms 就绪)` : `已启动 (PID ${r.pid})，但端口未在宽限期内就绪`,
          online: r.online,
          readyMs: r.readyMs,
        });
      } catch (err) {
        items.push({ name, ok: false, action: 'failed', message: (err as Error).message.split('\n')[0] ?? '启动失败' });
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
      const run = this.svc.buildRunView(svc, true, { withLog: false });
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

