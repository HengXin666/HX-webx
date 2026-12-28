// Typed subscriptions to the store keys the views share
import { useEffect, useMemo, useState } from 'react';
import { computeAttention } from '../domain/attention';
import type { NotifyConfigView, NotifySummary, SnapshotProject, SnapshotServer, WatchdogSummary } from '../platformTypes';
import type { ServiceView } from '../types';
import { useResource } from './store';

export const CORE_PERIOD = 3000;
// The notification config only feeds the "desktop unreachable" attention row outside the notification pages
const NOTIFY_CONFIG_PERIOD = 600_000;
const NONE: never[] = [];

export function useCore() {
  const services = useResource<ServiceView[]>('services', CORE_PERIOD);
  const projects = useResource<SnapshotProject[]>('projects', CORE_PERIOD);
  const info = useResource<SnapshotServer>('info', CORE_PERIOD);
  const watchdog = useResource<WatchdogSummary>('watchdog', CORE_PERIOD);
  return {
    services: services.data ?? (NONE as ServiceView[]),
    projects: projects.data ?? (NONE as SnapshotProject[]),
    info: info.data ?? null,
    watchdog: watchdog.data ?? null,
    loading: services.loading,
    error: services.data ? null : (services.error ?? null),
    // One snapshot feeds every core key, so refreshing one refreshes all
    refresh: services.refresh,
  };
}

// Ticks while enabled and the tab is visible, for clocks derived from timestamps (uptime, cooldowns) that the snapshot does not move
export function useNow(periodMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      if (!document.hidden) setNow(Date.now());
    }, periodMs);
    return () => clearInterval(id);
  }, [periodMs, enabled]);
  return now;
}

export function useAttention() {
  const core = useCore();
  const notify = useResource<NotifyConfigView>('notifyConfig', NOTIFY_CONFIG_PERIOD);
  const cooling = core.services.some((s) => (s.run.respawn?.circuitOpenUntil ?? 0) > Date.now());
  const now = useNow(5000, cooling);
  const items = useMemo(
    () => computeAttention({ services: core.services, info: core.info, watchdog: core.watchdog, notify: notify.data ?? null, now }),
    [core.services, core.info, core.watchdog, notify.data, now],
  );
  return { ...core, attention: items };
}

export const useNotifySummary = () => useResource<NotifySummary>('notifications', CORE_PERIOD).data ?? null;
export function useService(name: string) {
  const core = useCore();
  return { ...core, svc: core.services.find((s) => s.name === name) ?? null };
}
