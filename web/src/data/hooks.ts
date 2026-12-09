// Typed subscriptions to the store keys the views share
import { useMemo } from 'react';
import { computeAttention } from '../domain/attention';
import type {
  AutostartStatus,
  OpsWatchdogResponse,
  ReminderList,
  ServerInfo,
  ServiceGroupView,
  ServiceView,
} from '../types';
import { useResource } from './store';

export const CORE_PERIOD = 3000;
const NONE: never[] = [];

export function useCore() {
  const services = useResource<ServiceView[]>('services', CORE_PERIOD);
  const groups = useResource<ServiceGroupView[]>('groups', CORE_PERIOD);
  const info = useResource<ServerInfo>('info', CORE_PERIOD);
  const watchdog = useResource<OpsWatchdogResponse>('watchdog', CORE_PERIOD);
  return {
    services: services.data ?? (NONE as ServiceView[]),
    groups: groups.data ?? (NONE as ServiceGroupView[]),
    info: info.data ?? null,
    watchdog: watchdog.data ?? null,
    loading: services.loading,
    error: services.data ? null : (services.error ?? null),
    refresh: () => {
      services.refresh();
      groups.refresh();
      info.refresh();
      watchdog.refresh();
    },
  };
}

export function useAttention() {
  const core = useCore();
  const items = useMemo(
    () => computeAttention({ services: core.services, groups: core.groups, info: core.info, ops: core.watchdog }),
    [core.services, core.groups, core.info, core.watchdog],
  );
  return { ...core, attention: items };
}

export const useAutostart = () => useResource<AutostartStatus>('autostart', CORE_PERIOD);
export const useReminders = (periodMs = 30_000) => useResource<ReminderList>('reminders', periodMs);

export function useService(name: string) {
  const core = useCore();
  return { ...core, svc: core.services.find((s) => s.name === name) ?? null };
}
