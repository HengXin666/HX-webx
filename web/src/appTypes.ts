// Front-end copy of the launcher shapes in server/src/apps/types.ts; the panel never imports server source

export type AppKind = 'service' | 'desktop';
export type AppState = 'running' | 'starting' | 'stopping' | 'restarting' | 'stopped' | 'failed';
export type Origin = 'launcher' | 'unit' | 'menu' | 'legacy';

export interface AppView {
  id: string;
  title: string;
  kind: AppKind;
  runnerType: 'transient' | 'unit';
  pinned: boolean;
  autostart: boolean;
  desktopId: string | null;
  url: string | null;
  hasIcon: boolean;
  state: AppState;
  origin: Origin | null;
  units: string[];
  mainPid: number | null;
  since: number | null;
  nRestarts: number;
  memoryBytes: number | null;
  cpuPercent: number | null;
  health: 'ok' | 'bad' | 'unknown' | null;
  stale: boolean;
  adoptedAt: number | null;
  lastError: string | null;
}

export interface OrphanUnit {
  unit: string;
  mainPid: number | null;
  memoryBytes: number | null;
}

export interface AppsSnapshot {
  systemd: { available: boolean; reason?: string };
  apps: AppView[];
  orphans: OrphanUnit[];
  checkedAt: number;
}

export interface DiscoveredApp {
  key: string;
  suggestedId: string;
  kind: AppKind;
  title: string;
  desktopId: string | null;
  icon: string | null;
  runner: { type: 'transient'; exec: string[] } | { type: 'unit'; unit: string };
  hidden: boolean;
  registeredAs: string | null;
}

export interface AppLogs {
  units: string[];
  lines: string[];
}
