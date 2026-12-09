// One aggregated read for the panel; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { Autostart } from './autostart.js';
import type { GroupStore } from './groups.js';
import type { HealthMonitor } from './health.js';
import type { NotifyHub } from './notifyHub.js';
import type { Registry } from './registry.js';
import type { ServiceControl } from './serviceControl.js';
import { summarizeWatchdog } from './supervisor.js';
import type { Watchdog } from './watchdog.js';
import { WATCHDOG_INTERVAL_MS } from './watchdog.js';
import type { Snapshot, SnapshotAttention, SnapshotGroup, SnapshotService } from './types.js';

export interface SnapshotDeps {
  registry: Registry;
  health: HealthMonitor;
  groups: GroupStore;
  control: ServiceControl;
  watchdog: Watchdog;
  hub: NotifyHub;
  autostart: Autostart;
  version: string;
  killEnabled: boolean;
  bootedAt: number;
  startedAt: number;
}

/**
 * Same sources as /services, /groups, /info, /autostart and /ops/watchdog, without the
 * fields that move on every read (uptimeSec, lastCheckedAt, recentLog), so that an
 * unchanged system hashes to the same ETag.
 */
export async function buildSnapshot(d: SnapshotDeps): Promise<Snapshot> {
  const list = d.registry.list();
  await d.health.checkMany(list);
  const now = Date.now();
  const services: SnapshotService[] = list.map((s) => {
    const h = d.health.get(s.name);
    const { recentLog: _log, uptimeSec: _up, ...run } = d.control.buildRunView(s, h.online, { withLog: false });
    return { ...s, online: h.online, failCount: h.failCount, groups: d.groups.groupsOf(s.name).map((g) => g.name), run };
  });
  const byName = new Map(services.map((s) => [s.name, s]));

  // Same aggregation as GroupControl.buildGroupView, read from the rows above instead of a second pass over the logs
  const groups: SnapshotGroup[] = d.groups.list().map((g) => {
    const members = g.members.map((n) => byName.get(n)).filter((m): m is SnapshotService => m !== undefined);
    const runningCount = members.filter((m) => m.run.state === 'running').length;
    return {
      name: g.name,
      ...(g.title ? { title: g.title } : {}),
      order: g.order,
      members: g.members,
      autostart: g.autostart,
      total: members.length,
      onlineCount: members.filter((m) => m.online).length,
      runningCount,
      healthy: runningCount > 0 && !members.some((m) => m.run.state === 'failed'),
      empty: members.length === 0,
    };
  });

  const circuitOpen = (s: SnapshotService) => (s.run.respawn?.circuitOpenUntil ?? 0) > now;
  const disabled = (s: SnapshotService) => s.run.respawn?.disabledAt !== undefined;
  const offline = (s: SnapshotService) => !s.online && s.run.state === 'unmanaged';
  const attention: SnapshotAttention = {
    failed: services.filter((s) => s.run.state === 'failed').length,
    degraded: services.filter((s) => s.run.state === 'degraded').length,
    offline: services.filter(offline).length,
    circuitOpen: services.filter(circuitOpen).length,
    autoDisabled: services.filter(disabled).length,
    total: services.filter((s) => s.run.state === 'failed' || s.run.state === 'degraded' || offline(s) || circuitOpen(s) || disabled(s)).length,
  };

  const lastBoot = d.autostart.boots.last();
  return {
    version: 1,
    server: {
      name: 'HX-Webx Registry',
      version: d.version,
      pid: process.pid,
      startedAt: d.startedAt,
      bootedAt: d.bootedAt,
      execMode: d.control.host.mode,
      execDetail: d.control.host.detail,
      killEnabled: d.killEnabled,
      launchEnabled: d.killEnabled,
      autostartMode: d.autostart.mode,
      autostartDetail: d.autostart.detail,
      serviceCount: services.length,
      groupCount: groups.length,
    },
    services,
    groups,
    attention,
    watchdog: {
      enabled: (process.env.HX_WEBX_WATCHDOG ?? '1') !== 'false',
      intervalMs: WATCHDOG_INTERVAL_MS,
      ...summarizeWatchdog(d.watchdog.overview()),
    },
    notifications: { unread: d.hub.unread(), lastReadAt: d.hub.lastReadAt, quietNow: d.hub.quietNow() },
    autostart: {
      enabled: (process.env.HX_WEBX_AUTOSTART ?? '1') !== 'false',
      planItems: d.autostart.currentPlan().items.length,
      lastBoot: lastBoot
        ? { at: lastBoot.at, trigger: lastBoot.trigger, ok: lastBoot.ok, durationMs: lastBoot.durationMs, note: lastBoot.note }
        : null,
    },
  };
}
