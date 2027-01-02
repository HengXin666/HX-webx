// Turns one /api/snapshot body into the core store keys; groups are aggregated here the way the server's buildGroupView does
import { serviceDirectUrl } from '../directUrl';
import { cpuPercent } from '../domain/cpu';
import type { Snapshot, SnapshotGroup } from '../platformTypes';
import type { GroupMemberView, ServiceGroupView, ServiceView } from '../types';

export const CORE_KEYS = ['services', 'groups', 'info', 'watchdog', 'notifications'] as const;
export type CoreKey = (typeof CORE_KEYS)[number];

function groupView(g: SnapshotGroup, byName: Map<string, ServiceView>): ServiceGroupView {
  const membersView: GroupMemberView[] = g.members.map((name) => {
    const svc = byName.get(name);
    if (!svc) return { name, missing: true, online: false, runState: 'unknown', canStart: false, canStop: false, reason: '注册项已不存在' };
    return {
      name,
      missing: false,
      online: svc.online,
      runState: svc.run.state,
      canStart: svc.run.canStart,
      canStop: svc.run.canStop,
      reason: svc.run.startBlockedReason ?? svc.run.stopBlockedReason,
      port: svc.port,
      url: serviceDirectUrl(svc),
      workdir: svc.workdir,
      startCommand: svc.startCommand,
      ...(svc.run.respawn ? { respawn: svc.run.respawn } : {}),
    };
  });
  const live = membersView.filter((m) => !m.missing);
  return {
    name: g.name,
    title: g.title,
    order: g.order,
    members: g.members,
    membersView,
    total: g.total,
    onlineCount: g.onlineCount,
    runningCount: g.runningCount,
    empty: g.empty,
    healthy: g.healthy,
    canStartAll: live.some((m) => m.canStart),
    canStopAll: live.some((m) => m.canStop),
  };
}

export function coreValues(s: Snapshot): Record<CoreKey, unknown> {
  const at = Date.now();
  const services = s.services.map((x) => ({ ...x, run: { ...x.run, cpuPercent: cpuPercent(`svc:${x.name}`, x.run.cpuNanos, at) } }));
  const byName = new Map(services.map((x) => [x.name, x]));
  return {
    services,
    groups: s.groups.map((g) => groupView(g, byName)),
    info: s.server,
    watchdog: s.watchdog,
    notifications: s.notifications,
  };
}

// Run time is derived from startedAt so a running service does not change the snapshot every second
export function uptimeSec(startedAt: number | null | undefined, now = Date.now()): number | null {
  return startedAt ? Math.max(0, (now - startedAt) / 1000) : null;
}
