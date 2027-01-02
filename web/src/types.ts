// Wire types of the panel API, a front-end copy of server/src/types.ts
import type { DeployFields, DeployFieldsInput, SnapshotService } from './platformTypes';

export type Source = 'ai' | 'manual' | 'cli';

export interface RegisteredService extends DeployFields {
  name: string;
  host: string;
  port: number;
  protocol: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  workdir?: string;
  startCommand?: string;
  icon?: string;
  // hx-pxy 出口组 the service declared it goes out through
  egressGroup?: string;
  source: Source;
  createdAt: number;
  updatedAt: number;
  ttlMs: number;
  pinned?: boolean;
}

export type RunState = 'running' | 'stopped' | 'failed' | 'degraded';

export interface RespawnState {
  enabled: boolean;
  autoRestarts: number;
  lastRestartAt?: number;
  nextDelayMs: number;
  circuitOpenUntil?: number;
  circuitOpenCount: number;
  firstCircuitOpenAt?: number;
  crashTimes: number[];
  // false means the failed record predates this server process and the watchdog will never restart it
  seenRunning?: boolean;
  lastHandledExitAt?: number;
  nextAttemptAt?: number;
  disabledAt?: number;
  disabledReason?: string;
  note?: string;
}

export interface RunView {
  managed: boolean;
  state: RunState | 'unmanaged';
  pid: number | null;
  startedAt: number | null;
  uptimeSec: number | null;
  logFile: string | null;
  mode: string | null;
  command: string | null;
  daemonized: boolean;
  canStart: boolean;
  canStop: boolean;
  startBlockedReason?: string;
  stopBlockedReason?: string;
  note?: string;
  recentLog: string;
  respawn?: RespawnState;
  // Read from the service's systemd unit; absent for a service the daemon has never run
  unit?: string;
  memoryBytes?: number;
  cpuNanos?: number;
  tasks?: number;
  // the unit runs an older declaration; the next restart applies the current one
  stale?: boolean;
  // derived in the panel from two cpuNanos readings; null until the second one
  cpuPercent?: number | null;
}

// The panel reads services from /api/snapshot, which leaves out uptimeSec, lastCheckedAt and recentLog
export type ServiceView = SnapshotService;

export interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface ProcessInfo {
  pid: number;
  command: string;
  args: string[];
  startedAt: number | null;
}

export interface PortQueryResult {
  port: number;
  used: boolean;
  services: ServiceView[];
  processes: ProcessInfo[];
}

export interface RegisterRequest {
  name: string;
  port: number;
  host?: string;
  protocol?: 'http' | 'https';
  path?: string;
  healthPath?: string;
  description?: string;
  workdir?: string;
  startCommand?: string;
  icon?: string;
  egressGroup?: string | null;
  source?: Source;
  ttlMs?: number;
  pinned?: boolean;
  env?: DeployFieldsInput['env'];
  preStart?: DeployFieldsInput['preStart'];
  stopTimeoutMs?: DeployFieldsInput['stopTimeoutMs'];
  readyTimeoutMs?: DeployFieldsInput['readyTimeoutMs'];
}

// The name is the registry key and lives in the URL; the body replaces every other field
export type UpdateServiceRequest = Omit<RegisterRequest, 'name'>;

export interface LaunchResult {
  name: string;
  pid: number;
  mode: string;
  logFile: string;
  startedAt: number;
  online: boolean;
  readyMs: number | null;
  warning?: string;
  logTail: string;
}

export interface StopResult {
  name: string;
  signal: 'SIGTERM' | 'SIGKILL';
  ok: boolean;
  message: string;
  killedPids: number[];
}

export interface LogResult {
  name: string;
  logFile: string | null;
  exists: boolean;
  size: number;
  truncated: boolean;
  content: string;
}

export interface ServerInfo {
  version: string;
  name: string;
  serviceCount: number;
  groupCount: number;
  killEnabled: boolean;
  launchEnabled: boolean;
  execMode: string;
  execDetail: string;
  execReason?: string;
  hostUid: number;
  hostGid: number;
  listen: string[];
  dataDir: string;
  uptimeSec: number;
  startedAt: number;
  proxyPrefix: string;
  apiPrefix: string;
  pid: number;
  bootedAt: number;
  build: { commit: string | null };
}

export interface ServiceGroup {
  name: string;
  title?: string;
  description?: string;
  order: number;
  // Member order is start order
  members: string[];
  source: Source;
  createdAt: number;
  updatedAt: number;
}

export interface GroupMemberView {
  name: string;
  missing: boolean;
  online: boolean;
  runState: RunView['state'] | 'unknown';
  canStart: boolean;
  canStop: boolean;
  reason?: string;
  port?: number;
  // Direct URL of the member computed by the server, not the /proxy mapping
  url?: string;
  workdir?: string;
  startCommand?: string;
  respawn?: RespawnState;
}

// Built on the client from the snapshot; description and source come from /api/groups only on the pages that show them
export interface ServiceGroupView extends Omit<ServiceGroup, 'description' | 'source' | 'createdAt' | 'updatedAt'> {
  description?: string;
  source?: Source;
  membersView: GroupMemberView[];
  total: number;
  onlineCount: number;
  runningCount: number;
  empty: boolean;
  healthy: boolean;
  canStartAll: boolean;
  canStopAll: boolean;
}

export interface GroupRequest {
  name: string;
  title?: string;
  description?: string;
  order?: number;
  members: string[];
  source?: Source;
}

export interface GroupActionItem {
  name: string;
  ok: boolean;
  action: 'started' | 'stopped' | 'skipped' | 'failed';
  message: string;
  online?: boolean;
  readyMs?: number | null;
}

export interface GroupActionResult {
  name: string;
  ok: boolean;
  items: GroupActionItem[];
  summary: string;
}

export type OpsEventLevel = 'info' | 'warn' | 'error';

export interface OpsEvent {
  id: number;
  at: number;
  level: OpsEventLevel;
  type: string;
  service?: string;
  group?: string;
  message: string;
  detail?: Record<string, string | number | boolean | null>;
}

export interface OpsEventsResponse {
  events: OpsEvent[];
  days: string[];
  buffered: number;
  bytes: number;
}

// One supervisor entry as hx-webxd reads it from its unit; services and apps share the shape, kind tells them apart
export interface UnitStatus {
  kind: 'service' | 'app';
  key: string;
  unit: string;
  active: string;
  sub: string;
  mainPid: number;
  nRestarts: number;
  exitStatus: number;
  memoryBytes?: number;
  cpuNanos?: number;
  tasks?: number;
  // RFC 3339; absent while the unit has never run
  since?: string;
  slice?: string;
  stale?: boolean;
  intent?: 'run' | 'stopped';
  pinned?: boolean;
  breaker: { phase: 'closed' | 'cooling' | 'disabled'; crashes?: string[]; trips?: number; until?: string };
}

export interface OpsWatchdogResponse {
  enabled: boolean;
  intervalMs: number;
  watched: number;
  circuitOpen: number;
  disabled: number;
  autoRestarts: number;
  notify: { available: boolean; reason?: string; source?: string };
  items: UnitStatus[];
}

export type CredentialType = 'bearer' | 'basic' | 'header' | 'form-login';

export interface CredentialCoverageItem {
  name: string;
  configured: boolean;
  type: CredentialType | null;
  hint: string | null;
  note: string | null;
}

export interface CredentialCoverage {
  items: CredentialCoverageItem[];
  total: number;
  configuredCount: number;
  tickets: unknown;
}

export interface CredentialListItem {
  service: string;
  type: CredentialType;
  hint: string;
  note?: string;
}
