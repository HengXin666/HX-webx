// Turns one /api/snapshot body into the core store keys
import type { Snapshot } from '../platformTypes';

export const CORE_KEYS = ['services', 'projects', 'info', 'watchdog', 'notifications'] as const;
export type CoreKey = (typeof CORE_KEYS)[number];

export function coreValues(s: Snapshot): Record<CoreKey, unknown> {
  return {
    services: s.services,
    projects: s.projects,
    info: s.server,
    watchdog: s.watchdog,
    notifications: s.notifications,
  };
}

// Run time is derived from startedAt so a running service does not change the snapshot every second
export function uptimeSec(startedAt: number | null | undefined, now = Date.now()): number | null {
  return startedAt ? Math.max(0, (now - startedAt) / 1000) : null;
}
