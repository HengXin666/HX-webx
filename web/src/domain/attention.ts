// The one answer to "what needs a human now", shared by the overview list, the sidebar badges and the bell.
// Only things the watchdog cannot fix are listed; stopped-on-purpose and self-healing services are not, or the list never empties
// and gets ignored. Services failing for the same reason are merged into one row for the same reason
import { href, serviceHref, groupHref } from '../route';
import type { NotifyConfigView, SnapshotServer, WatchdogSummary } from '../platformTypes';
import type { ServiceGroupView, ServiceView } from '../types';
import { isSelfHealing } from './health';

export type AttentionLevel = 'error' | 'warn' | 'info';

export interface AttentionItem {
  id: string;
  level: AttentionLevel;
  title: string;
  detail: string;
  services?: string[];
  groups?: string[];
  // Where "去处理" goes
  to: string;
}

export interface AttentionInput {
  services: ServiceView[];
  groups: ServiceGroupView[];
  info: (SnapshotServer & { execReason?: string }) | null;
  watchdog: Pick<WatchdogSummary, 'enabled'> | null;
  // Loaded lazily; until then the desktop-channel row is simply not computed
  notify: NotifyConfigView | null;
  now?: number;
}

const WATCHDOG = href({ page: 'monitor', tab: 'watchdog' });

function preview(names: string[], max = 6): string {
  return names.length <= max ? names.join(' / ') : `${names.slice(0, max).join(' / ')} 等 ${names.length} 个`;
}

function targetOf(names: string[]): string {
  return names.length === 1 ? serviceHref(names[0]!) : href({ page: 'services' }, { q: names[0] });
}

interface Bucket {
  reason: string;
  label: string;
  hint: string;
  services: ServiceView[];
}

export function computeAttention({ services, groups, info, watchdog, notify, now = Date.now() }: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];

  if (info?.execMode === 'unavailable') {
    items.push({
      id: 'env:exec',
      level: 'error',
      title: '守护进程不管理 systemd unit, 无法启动/停止任何服务',
      detail: `${info.execDetail || 'systemd --user 不可用'}; 服务的启停, 看护和应用启动器都只读`,
      to: href({ page: 'settings', section: 'about' }),
    });
  }
  if (info && info.launchEnabled === false) {
    items.push({
      id: 'env:kill-disabled',
      level: 'error',
      title: '启动/停止被环境变量禁用 (KILL_ENABLED=false)',
      detail: '注册与代理照常, 但无法从面板启停; 崩溃看护同样无法重启服务',
      to: href({ page: 'settings', section: 'about' }),
    });
  }
  // Without units there is nothing to watch, and the exec row above already says why
  if (watchdog && !watchdog.enabled && info?.execMode !== 'unavailable') {
    items.push({
      id: 'env:watchdog-off',
      level: 'warn',
      title: '崩溃看护未运行',
      detail: '服务异常退出后不会自动重启, 也不会发桌面通知; 事件流仍照常记录',
      to: WATCHDOG,
    });
  }
  // Desktop unreachable only matters when it is the one channel that would carry an alert
  const desktopOn = notify?.channels.some((c) => c.type === 'desktop' && c.enabled);
  const otherOn = notify?.channels.some((c) => c.type === 'webhook' && c.enabled);
  if (notify && desktopOn && !otherOn && !notify.desktop.available) {
    items.push({
      id: 'env:notify',
      level: 'warn',
      title: '桌面通知不可用, 也没有启用其他通知渠道',
      detail: `${notify.desktop.reason ?? '未探测到桌面会话'}; 崩溃与熔断不会被推送 (看护仍照常自愈). 加一个 webhook 渠道就能在手机上收到`,
      to: href({ page: 'notifications', tab: 'channels' }),
    });
  }

  const byPort = new Map<number, ServiceView[]>();
  for (const s of services) byPort.set(s.port, [...(byPort.get(s.port) ?? []), s]);
  for (const [port, list] of byPort) {
    if (list.length < 2) continue;
    items.push({
      id: `port:${port}`,
      level: 'error',
      title: `端口 ${port} 被 ${list.length} 个注册项同时占用`,
      detail: `${list.map((s) => s.name).join(' / ')}; 同一时刻只有一个能起来, 另一个会以端口占用失败`,
      to: href({ page: 'monitor', tab: 'ports' }, { port }),
    });
  }

  const buckets = new Map<string, Bucket>();
  const push = (reason: string, label: string, hint: string, svc: ServiceView) => {
    const b = buckets.get(reason) ?? { reason, label, hint, services: [] };
    b.services.push(svc);
    buckets.set(reason, b);
  };
  const unmanagedOffline: ServiceView[] = [];

  for (const svc of services) {
    const rs = svc.run.respawn;
    if (rs?.disabledAt) {
      push('disabled', '连崩被熔断, 看护已自动停用', '修复原因后手动「启动」即会重新纳入看护', svc);
      continue;
    }
    if (rs?.circuitOpenUntil && rs.circuitOpenUntil > now) {
      push('circuit', '连崩被熔断, 看护正在冷却', '冷却结束会自动重试一次; 反复熔断会自动停用看护', svc);
      continue;
    }
    if (svc.run.state === 'failed') {
      if (isSelfHealing(svc)) continue;
      if (!rs) push('nomgmt', '已退出, 且不是面板启动的', '面板不会去动别人起的进程; 用「启动」纳管后才受看护保护', svc);
      else if (!rs.enabled) push('off', '已退出, 但看护是关闭的', '在看护页打开该服务的看护, 之后崩溃会被自动拉起', svc);
      else if (!rs.seenRunning)
        push('unseen', '已退出, 且看护从未见它运行过 (面板重启后留下的记录)', '看护不会追认重启这类记录; 点「启动」即可恢复', svc);
      else push('stuck', '已退出, 看护未能拉起', '看护已尝试但启动失败, 原因见该服务日志', svc);
      continue;
    }
    if (!svc.online && svc.run.state === 'unmanaged' && svc.startCommand?.trim()) unmanagedOffline.push(svc);
  }

  for (const b of buckets.values()) {
    const names = b.services.map((s) => s.name);
    items.push({
      id: `svc:${b.reason}`,
      level: b.reason === 'circuit' ? 'warn' : 'error',
      title: names.length === 1 ? `${names[0]} ${b.label}` : `${names.length} 个服务${b.label}`,
      detail: `${b.hint}. 涉及: ${preview(names)}`,
      services: names,
      to: b.reason === 'off' || b.reason === 'circuit' || b.reason === 'disabled' ? WATCHDOG : targetOf(names),
    });
  }

  if (unmanagedOffline.length > 0) {
    const names = unmanagedOffline.map((s) => s.name);
    items.push({
      id: 'svc:unmanaged-offline',
      level: 'warn',
      title:
        names.length === 1
          ? `${names[0]} 离线, 且不是面板启动的 (看护管不到它)`
          : `${names.length} 个服务离线, 且不是面板启动的 (看护管不到它们)`,
      detail: `可能是终端手起后挂掉的; 用面板「启动」纳管后, 崩溃才会被自动恢复. 涉及: ${preview(names)}`,
      services: names,
      to: targetOf(names),
    });
  }

  // A group is listed only when it is entirely down and at least one failed member is not already covered above
  const covered = new Set<string>([...unmanagedOffline.map((s) => s.name)]);
  for (const b of buckets.values()) for (const s of b.services) covered.add(s.name);
  const deadGroups = groups.filter(
    (g) => !g.empty && g.runningCount === 0 && g.membersView.some((m) => m.runState === 'failed' && !covered.has(m.name)),
  );
  if (deadGroups.length > 0) {
    const names = deadGroups.map((g) => g.title || g.name);
    items.push({
      id: 'grp:all-dead',
      level: 'error',
      title:
        names.length === 1
          ? `服务组「${names[0]}」整组不可用 (没有任何成员在运行)`
          : `${names.length} 个服务组整组不可用 (没有任何成员在运行)`,
      detail: `整组功能现在完全不可用, 进入组可一键重起. 涉及: ${preview(names)}`,
      services: deadGroups.flatMap((g) => g.membersView.filter((m) => m.runState === 'failed').map((m) => m.name)),
      groups: deadGroups.map((g) => g.name),
      to: groupHref(deadGroups[0]!.name),
    });
  }

  const rank: Record<AttentionLevel, number> = { error: 0, warn: 1, info: 2 };
  return items.sort((a, b) => rank[a.level] - rank[b.level] || a.title.localeCompare(b.title));
}

export function countByLevel(items: AttentionItem[]): Record<AttentionLevel, number> {
  const c = { error: 0, warn: 0, info: 0 };
  for (const i of items) c[i.level] += 1;
  return c;
}

// Services the watchdog gave up on or is cooling down: the watchdog nav badge, read from the same list
export function watchdogAlertCount(items: AttentionItem[]): number {
  return items
    .filter((i) => i.id === 'svc:disabled' || i.id === 'svc:circuit')
    .reduce((n, i) => n + (i.services?.length ?? 0), 0);
}
