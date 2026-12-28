// Start or stop every service of a project at once; no order, each start waits for its own port
import type { ServiceControl } from './serviceControl.js';
import type { GroupActionItem, GroupActionResult, RegisteredService } from './types.js';
import { checkHealth } from './processUtils.js';

function summarize(verb: '启动' | '停止', name: string, items: GroupActionItem[]): string {
  const done = items.filter((i) => i.action === (verb === '启动' ? 'started' : 'stopped')).length;
  const skipped = items.filter((i) => i.action === 'skipped').length;
  const failed = items.filter((i) => !i.ok);
  const parts = [`${verb} ${done} 个`];
  if (skipped > 0) parts.push(`跳过 ${skipped} 个`);
  if (failed.length > 0) parts.push(`失败 ${failed.length} 个: ${failed.map((i) => `${i.name}(${i.message})`).join('; ')}`);
  return `${name}: ${parts.join(', ')}`;
}

const firstLine = (err: unknown, fallback: string) => (err as Error).message.split('\n')[0] ?? fallback;

export class GroupControl {
  constructor(private svc: ServiceControl) {}

  /** A member that already answers on its port is skipped, whoever started it */
  async startAll(name: string, members: RegisteredService[]): Promise<GroupActionResult> {
    const items = await Promise.all(
      members.map(async (svc): Promise<GroupActionItem> => {
        const online = await checkHealth(svc.host, svc.port, svc.protocol, svc.healthPath ?? '/', 2000);
        const run = this.svc.buildRunView(svc, online, { withLog: false });
        if (run.state === 'running' || online) return { name: svc.name, ok: true, action: 'skipped', message: '已在运行' };
        if (!run.canStart && run.state !== 'degraded') return { name: svc.name, ok: false, action: 'failed', message: run.startBlockedReason ?? '不可启动' };
        try {
          const r = await this.svc.start(svc, { via: 'panel' });
          return { name: svc.name, ok: true, action: 'started', message: r.online ? `已启动 (PID ${r.pid})` : `已启动 (PID ${r.pid})，端口未就绪`, online: r.online, readyMs: r.readyMs };
        } catch (err) {
          return { name: svc.name, ok: false, action: 'failed', message: firstLine(err, '启动失败') };
        }
      }),
    );
    return { name, ok: items.every((i) => i.ok), items, summary: summarize('启动', name, items) };
  }

  /** Only processes the panel started; external members are left alone */
  async stopAll(name: string, members: RegisteredService[]): Promise<GroupActionResult> {
    const items = await Promise.all(
      members.map(async (svc): Promise<GroupActionItem> => {
        const run = this.svc.buildRunView(svc, true, { withLog: false });
        if (!run.managed) return { name: svc.name, ok: true, action: 'skipped', message: '不是面板启动的' };
        if (!run.canStop) return { name: svc.name, ok: true, action: 'skipped', message: '已经不在运行' };
        try {
          const r = await this.svc.stop(svc, 'SIGTERM');
          return { name: svc.name, ok: r.ok, action: r.ok ? 'stopped' : 'failed', message: r.message };
        } catch (err) {
          return { name: svc.name, ok: false, action: 'failed', message: firstLine(err, '停止失败') };
        }
      }),
    );
    return { name, ok: items.every((i) => i.ok), items, summary: summarize('停止', name, items) };
  }
}
