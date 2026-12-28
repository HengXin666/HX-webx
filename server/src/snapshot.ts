// One aggregated read for the panel; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { HealthMonitor } from './health.js';
import type { NotifyHub } from './notifyHub.js';
import type { Registry } from './registry.js';
import type { ServiceControl } from './serviceControl.js';
import { summarizeWatchdog } from './supervisor.js';
import type { Watchdog } from './watchdog.js';
import { WATCHDOG_INTERVAL_MS } from './watchdog.js';
import { portRange } from './portAlloc.js';
import { projectOf } from './project.js';
import type { Snapshot, SnapshotAttention, SnapshotProject, SnapshotService } from './types.js';

export interface SnapshotDeps {
  registry: Registry;
  health: HealthMonitor;
  control: ServiceControl;
  watchdog: Watchdog;
  hub: NotifyHub;
  version: string;
  killEnabled: boolean;
  bootedAt: number;
  startedAt: number;
}

/**
 * Same sources as /services, /projects, /info and /ops/watchdog, without the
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
    return { ...s, online: h.online, failCount: h.failCount, project: projectOf(d.control.host, s), run };
  });
  const byProject = new Map<string, SnapshotService[]>();
  for (const s of services) byProject.set(s.project, [...(byProject.get(s.project) ?? []), s]);
  const projects: SnapshotProject[] = [...byProject].map(([name, members]) => {
    const runningCount = members.filter((m) => m.run.state === 'running').length;
    return {
      name,
      members: members.map((m) => m.name),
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
      serviceCount: services.length,
      portRange: portRange(),
    },
    services,
    projects,
    attention,
    watchdog: {
      enabled: (process.env.HX_WEBX_WATCHDOG ?? '1') !== 'false',
      intervalMs: WATCHDOG_INTERVAL_MS,
      ...summarizeWatchdog(d.watchdog.overview()),
    },
    notifications: { unread: d.hub.unread(), lastReadAt: d.hub.lastReadAt },
  };
}
