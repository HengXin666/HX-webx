// Launcher shapes: the wire of hx-webxd's /api/apps and the app manager, and the view the tiles draw
import type { UnitStatus } from './types';

export type AppKind = 'service' | 'desktop';
export type AppState = 'running' | 'starting' | 'stopping' | 'restarting' | 'stopped' | 'failed';
export type Origin = 'launcher' | 'unit';

export interface ManagedInfo {
  source?: string;
  version?: string;
  // newest release the last check saw
  latest?: string;
  previous?: string;
  // the manifest declares a GitHub release or an update script
  updatable: boolean;
}

export interface AppWire {
  id: string;
  title: string;
  kind: AppKind;
  runner: { type: 'transient'; exec: string[] } | { type: 'unit'; unit: string };
  pinned: boolean;
  autostart: boolean;
  desktopId?: string;
  icon?: string;
  url?: string;
  health?: { url: string };
  status?: UnitStatus;
  running?: boolean;
  managed?: ManagedInfo;
}

export interface AppsWire {
  apps: AppWire[];
  units: boolean;
  unitsReason?: string;
  manager?: boolean;
  managerReason?: string;
}

export interface AppView {
  id: string;
  title: string;
  kind: AppKind;
  runnerType: 'transient' | 'unit';
  pinned: boolean;
  autostart: boolean;
  desktopId: string | null;
  url: string | null;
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
  lastError: string | null;
  managed: ManagedInfo | null;
}

export interface AppsSnapshot {
  systemd: { available: boolean; reason?: string };
  manager: { available: boolean; reason?: string };
  apps: AppView[];
}

export interface AppLogs {
  id: string;
  unit: string;
  lines: string[];
}

// App manager wire: internal/appmgr's Report, CheckResult and UpdateResult

export interface ScanSource {
  kind: string;
  path: string;
  target?: string;
  version?: string;
  missing?: boolean;
  title?: string;
  active?: string;
}

export interface Candidate {
  key: string;
  title: string;
  suggestedId: string;
  registered?: string;
  appImage?: string;
  version?: string;
  desktopId?: string;
  unit?: string;
  running: boolean;
  sources: ScanSource[];
}

export type FindingKind = 'unregistered' | 'duplicate' | 'stale' | 'orphan-menu' | 'orphan-unit' | 'broken-link';

export interface Finding {
  kind: FindingKind;
  app: string;
  reason: string;
  paths: string[];
  // files the trash endpoint accepts for this finding; empty when only the owner can act
  trash?: string[];
  bytes?: number;
}

export interface ScanReport {
  candidates: Candidate[];
  findings: Finding[];
  warnings?: string[];
}

export interface CheckResult {
  id: string;
  installed: string;
  latest: string;
  newer: boolean;
  url?: string;
}

export interface UpdateResult {
  id: string;
  from: string;
  to: string;
  changed: boolean;
  method: string;
  verified?: string;
  restarted: boolean;
  notes?: string[];
}
